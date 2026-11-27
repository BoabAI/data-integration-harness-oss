import { query, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { readFileSync, statSync } from 'fs'
import { homedir } from 'os'
import type Database from 'better-sqlite3'
import { createBusinessTool } from './tools'
import { buildSystemPrompt } from './skill'
import { resolveClaudePath } from './claude-path'
import { join } from 'path'

const execFileAsync = promisify(execFile)

const MODEL_ALIASES: Record<string, string> = {
  opus: 'claude-opus-4-6',
  sonnet: 'claude-sonnet-4-6',
  haiku: 'claude-haiku-4-5-20251001'
}

export type ChunkType = 'thinking' | 'text' | 'tool_use'

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s
}

function buildToolLabel(toolName: string, input: Record<string, unknown>): string {
  // Our business tool — label by action
  if (toolName === 'mcp__business__business_tool') {
    const action = (input.action as string) ?? 'working'
    switch (action) {
      case 'query': return `Running query: ${input.query_name ?? 'custom'}`
      case 'list_queries': return 'Listing saved queries'
      case 'update_query': return `Updating query: ${input.query_name ?? ''}`
      case 'delete_query': return `Deleting query: ${input.query_name ?? ''}`
      case 'get_components': return 'Getting dashboard components'
      case 'add_component': return `Adding component: ${input.title ?? 'untitled'}`
      case 'update_component': return `Updating component: ${input.title ?? input.id ?? ''}`
      case 'remove_component': return 'Removing component'
      case 'reorder_components': return 'Reordering dashboard'
      default: return `Business tool: ${action}`
    }
  }

  // Pull out common fields for richer labels
  const filePath = input.file_path as string | undefined
  const fileName = filePath?.split('/').pop()
  const command = input.command as string | undefined
  const description = input.description as string | undefined
  const pattern = input.pattern as string | undefined

  // Bash / command execution
  if (command) {
    if (description) return description
    return `Running: ${truncate(command, 60)}`
  }

  // File operations (Read, Write, Edit) — show the filename
  if (fileName) {
    const verb = 'old_string' in input ? 'Editing' : 'content' in input ? 'Writing' : 'Reading'
    return `${verb}: ${fileName}`
  }

  // Grep / search — show the pattern
  if (pattern && !('max_results' in input)) {
    return `Searching for: ${truncate(pattern, 40)}`
  }

  // ToolSearch — show what it's looking for
  if ('query' in input && 'max_results' in input) {
    const query = input.query as string | undefined
    return query ? `Searching tools: ${truncate(query, 40)}` : 'Searching available tools'
  }

  // Glob — show the glob pattern
  if (pattern) {
    return `Finding files: ${truncate(pattern, 40)}`
  }

  // Generic fallback — clean up tool name
  const clean = toolName.replace(/^mcp__\w+__/, '').replace(/_/g, ' ')
  return `Using ${clean}`
}

export class BusinessAgent {
  private db: Database.Database
  private dataDir: string
  private cachedClaudePath: string | null = null
  private cachedModel: string | null = null
  private onDashboardChanged?: () => void
  private cachedBusinessServer: ReturnType<typeof createSdkMcpServer> | null = null
  private cachedSystemPrompt: string | null = null
  private cachedSkillMdMtime: number = 0

  constructor(db: Database.Database, dataDir: string, onDashboardChanged?: () => void) {
    this.db = db
    this.dataDir = dataDir
    this.onDashboardChanged = onDashboardChanged
  }

  async checkAuth(): Promise<boolean> {
    try {
      const claudePath = await this.getClaudePath()
      const { stdout } = await execFileAsync(claudePath, ['auth', 'status'])
      return !stdout.toLowerCase().includes('not logged in')
    } catch {
      return false
    }
  }

  private async getClaudePath(): Promise<string> {
    if (this.cachedClaudePath) return this.cachedClaudePath
    this.cachedClaudePath = await resolveClaudePath()
    return this.cachedClaudePath
  }

  async getSubscriptionTier(): Promise<string> {
    try {
      const claudePath = await this.getClaudePath()
      const ac = new AbortController()
      const q = query({
        prompt: 'hello',
        options: {
          maxTurns: 0,
          pathToClaudeCodeExecutable: claudePath,
          abortController: ac
        }
      })

      for await (const message of q) {
        if (message.type === 'result') {
          ac.abort()
          return 'active'
        }
      }
      return 'active'
    } catch {
      return 'unknown'
    }
  }

  async getModel(): Promise<string> {
    if (this.cachedModel) return this.cachedModel
    try {
      const settingsPath = join(homedir(), '.claude', 'settings.json')
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'))
      const raw = settings.model ?? ''
      this.cachedModel = MODEL_ALIASES[raw] ?? (raw || 'claude-sonnet-4-6')
      return this.cachedModel
    } catch {
      this.cachedModel = 'claude-sonnet-4-6'
      return this.cachedModel
    }
  }

  private buildQueryOptions() {
    // Reuse MCP server across calls — no need to recreate per query
    if (!this.cachedBusinessServer) {
      const businessTool = createBusinessTool(this.db, this.dataDir, this.onDashboardChanged)
      this.cachedBusinessServer = createSdkMcpServer({
        name: 'business',
        tools: [businessTool]
      })
    }

    // Rebuild system prompt only when SKILL.md changes
    const skillMdPath = join(this.dataDir, 'SKILL.md')
    let currentMtime = 0
    try { currentMtime = statSync(skillMdPath).mtimeMs } catch {}

    if (!this.cachedSystemPrompt || currentMtime !== this.cachedSkillMdMtime) {
      this.cachedSystemPrompt = buildSystemPrompt(this.db, skillMdPath)
      this.cachedSkillMdMtime = currentMtime
      console.log('[agent] system prompt rebuilt (SKILL.md changed or first call)')
    }

    return { businessServer: this.cachedBusinessServer, systemPrompt: this.cachedSystemPrompt }
  }

  async ask(
    question: string,
    onChunk?: (text: string, type: ChunkType) => void
  ): Promise<string> {
    const t0 = performance.now()

    const model = await this.getModel()
    const claudePath = await this.getClaudePath()
    const { businessServer, systemPrompt } = this.buildQueryOptions()

    const t1 = performance.now()
    console.log(`[timing] setup: ${(t1 - t0).toFixed(0)}ms`)

    let result = ''
    let turnNum = 0
    let turnStart = t1
    let toolCallsThisTurn: string[] = []
    let failedToolCalls = 0
    let successfulToolCalls = 0

    for await (const message of query({
      prompt: question,
      options: {
        model,
        systemPrompt,
        pathToClaudeCodeExecutable: claudePath,
        mcpServers: { business: businessServer },
        allowedTools: ['mcp__business__business_tool'],
        includePartialMessages: true,
        cwd: this.dataDir
      }
    })) {
      if (message.type === 'stream_event') {
        const event = message.event as any

        if (event.type === 'content_block_delta') {
          if (event.delta.type === 'thinking_delta') {
            onChunk?.(event.delta.thinking, 'thinking')
          } else if (event.delta.type === 'text_delta') {
            if (!result) {
              console.log(`[timing] first token: ${(performance.now() - t1).toFixed(0)}ms after query start`)
            }
            onChunk?.(event.delta.text, 'text')
            result += event.delta.text
          }
        }
      } else if (message.type === 'assistant') {
        turnNum++
        const elapsed = (performance.now() - turnStart).toFixed(0)
        turnStart = performance.now()
        const content = message.message?.content
        const blocks: string[] = []
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'text') {
              blocks.push('text')
              if (!result) {
                onChunk?.(block.text, 'text')
                result += block.text
              }
            } else if (block.type === 'tool_use') {
              const name = (block as any).name as string ?? ''
              const input = (block.input ?? {}) as Record<string, unknown>
              const label = buildToolLabel(name, input)
              const isBusinessTool = name === 'mcp__business__business_tool'
              if (isBusinessTool) {
                successfulToolCalls++
                onChunk?.(label, 'tool_use')
              } else {
                failedToolCalls++
              }
              blocks.push(`tool:${name}`)
              toolCallsThisTurn.push(label)
            } else if (block.type === 'thinking') {
              blocks.push('thinking')
            }
          }
        }
        console.log(`[turn ${turnNum}] ${elapsed}ms | blocks: [${blocks.join(', ')}] | tools: [${toolCallsThisTurn.join(', ')}]`)
        toolCallsThisTurn = []
      }
      if (message.type === 'result' && message.subtype === 'success') {
        if (!result && message.result) {
          result = message.result
        }
      }
    }

    const tEnd = performance.now()
    console.log(`[summary] total: ${(tEnd - t0).toFixed(0)}ms | turns: ${turnNum} | tool calls: ${successfulToolCalls} ok, ${failedToolCalls} failed | query: ${(tEnd - t1).toFixed(0)}ms`)

    return result
  }
}
