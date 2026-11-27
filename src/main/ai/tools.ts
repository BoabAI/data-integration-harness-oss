import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'fs'
import { join } from 'path'

// Every handler returns this shape. `isError` is only present on failure
// returns, so it must be optional — otherwise the success returns (which omit
// it) don't conform and reading `result.isError` fails to type-check.
type ToolResult = {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

const UNSAFE_SQL = /\b(DELETE|UPDATE|INSERT|DROP|ALTER|CREATE|TRUNCATE|REPLACE)\b/i
const SEMICOLON_INJECTION = /;/
const TABLELESS_QUERY = /^[\s]*SELECT\b(?![\s\S]*\bFROM\b)/i
const MAX_QUERY_ROWS = 100

export function countClearable(
  db: Database.Database,
  skillsDir: string
): { queries: number; components: number } {
  let queries = 0
  if (existsSync(skillsDir)) {
    queries = readdirSync(skillsDir).filter((f) => f.endsWith('.sql')).length
  }
  const row = db.prepare('SELECT COUNT(*) as n FROM dashboard_components').get() as { n: number }
  return { queries, components: row.n }
}

export function clearAllQueries(
  db: Database.Database,
  skillsDir: string,
  skillMdPath: string
): { deletedQueries: number; deletedComponents: number } {
  // Atomic DB delete first — single statement, no transaction needed.
  // Filesystem ops follow and are best-effort: if one unlink throws,
  // the function will throw with some files already removed. The function
  // is idempotent, so the caller can simply re-invoke to finish cleanup.
  const info = db.prepare('DELETE FROM dashboard_components').run()
  const deletedComponents = Number(info.changes ?? 0)

  let deletedQueries = 0
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir)) {
      if (name.endsWith('.sql')) {
        unlinkSync(join(skillsDir, name))
        deletedQueries += 1
      }
    }
  }

  // SKILL.md has no preamble — just `## name\ndescription` blocks. Truncating
  // to empty is the correct "clear" behavior. If a preamble is ever added,
  // preserve it here.
  writeFileSync(skillMdPath, '')

  return { deletedQueries, deletedComponents }
}

export function createBusinessTool(db: Database.Database, dataDir: string, onDashboardChanged?: () => void) {
  const skillsDir = join(dataDir, 'skills')
  const skillMdPath = join(dataDir, 'SKILL.md')

  if (!existsSync(skillsDir)) mkdirSync(skillsDir, { recursive: true })

  return tool(
    'business_tool',
    `Query business data, manage saved queries, and manage dashboard components.

Actions:
- query: Run a saved SQL query by query_name, or provide new sql to execute and auto-save. Requires query_name. If the query file doesn't exist yet, sql and description are required.
- list_queries: List all saved queries with descriptions and which dashboard components use them. No params needed.
- update_query: Update an existing saved query's SQL. Requires query_name and sql. Optional: description (updates SKILL.md). Validates and runs the SQL before saving.
- delete_query: Delete a saved query. Requires query_name. Fails if dashboard components reference it — remove those first.
- get_components: Return all dashboard components. No extra params needed.
- add_component: Add a dashboard component. Requires title, type, query_name (must reference an existing saved query), config (JSON string). Optional: size (default "medium"), frequency (default "realtime").
- update_component: Update a dashboard component. Requires id. Pass any fields to change (title, type, query_name, config, size, frequency).
- remove_component: Delete a dashboard component by id. Remaining components are re-ordered automatically.
- reorder_components: Set dashboard layout order. Requires ids (array of all component IDs in desired order).

Widget types — each type expects a specific SQL result shape:

number_box: Displays a single large number on a card.
  SQL must return exactly 1 row. Only the first column's value is displayed — all other columns are ignored.
  The value should be the actual metric (use SUM, AVG, MAX, etc.), NOT a COUNT of rows.
  Example: SELECT SUM(amount) as total_revenue FROM invoices
  Example: SELECT AVG(days_overdue) as avg_overdue FROM invoices WHERE status = 'overdue'
  Config: {"units": "currency"|"percentage", "currency_code": "AUD", "prefix": "$", "suffix": "%"}

bar_chart: Displays a vertical bar chart.
  SQL first column = category labels (X-axis). Remaining columns = numeric values (each becomes a bar series).
  Order your SQL results in the display order you want (e.g. ORDER BY month).
  Example: SELECT month, revenue FROM monthly_sales ORDER BY month
  Example: SELECT product_name, revenue, cost FROM products ORDER BY revenue DESC
  Config: {"x_axis_label": "Month", "y_axis_label": "Revenue", "color": "#2563eb", "units": "currency", "currency_code": "AUD"}

line_chart: Displays a line chart. Same SQL format as bar_chart.
  SQL first column = X-axis labels (usually dates/times). Remaining columns = numeric values (each becomes a line).
  Example: SELECT date, daily_sales FROM orders GROUP BY date ORDER BY date
  Config: same as bar_chart.

pie_chart: Displays a donut/pie chart.
  SQL must return exactly 2 columns: first column = slice name, second column = numeric value.
  Example: SELECT category, SUM(amount) as total FROM expenses GROUP BY category
  Config: {"colors": ["#2563eb", "#60a5fa", "#93c5fd"], "units": "currency", "currency_code": "AUD"}

table: Displays a scrollable data table with all columns.
  SQL can return any number of columns and rows. All columns are shown as table headers.
  Example: SELECT contact_name, email, phone, company FROM contacts LIMIT 50
  Config: {"columns": [{"key": "contact_name", "label": "Name"}, {"key": "amount", "label": "Amount", "align": "right", "format": "currency"}]}
  If config.columns is omitted, all columns from the SQL result are displayed with auto-generated headers.

Returns:
- query: { status: "ok", data: [...rows], source: "saved"|"new" }
- list_queries: { status: "ok", queries: [{ query_name, description, used_by: [{ id, title }] }] }
- update_query: { status: "ok", data: [...rows], source: "updated" }
- delete_query: { status: "ok" }
- get_components: { status: "ok", components: [...] }
- add_component: { status: "ok", component: {...} }
- update_component: { status: "ok", component: {...} }
- remove_component: { status: "ok" }
- reorder_components: { status: "ok", components: [...] }
- On error: { status: "error", message: "..." } with isError: true`,
    {
      action: z.enum(['query', 'list_queries', 'update_query', 'delete_query', 'get_components', 'add_component', 'update_component', 'remove_component', 'reorder_components']),
      query_name: z.string().optional().describe('Query name — matches a .sql file or becomes the new filename'),
      description: z.string().optional().describe('One-line description (required for new queries)'),
      sql: z.string().optional().describe('Raw SQL (required if no .sql file exists for this query_name)'),
      id: z.number().optional().describe('Component ID (required for update/remove)'),
      title: z.string().optional(),
      type: z.enum(['number_box', 'bar_chart', 'line_chart', 'pie_chart', 'table']).optional(),
      config: z.string().optional().describe('JSON config for the component'),
      size: z.enum(['small', 'medium', 'large']).optional(),
      frequency: z.enum(['realtime', 'hourly', 'daily', 'manual']).optional(),
      ids: z.array(z.number()).optional().describe('Ordered component IDs for reorder')
    },
    async (args) => {
      console.log(`[tool] business_tool called: action=${args.action}`, JSON.stringify(args, null, 2))
      try {
        let result: ToolResult
        switch (args.action) {
          case 'query':
            result = handleQuery(db, skillsDir, skillMdPath, args)
            break
          case 'list_queries':
            result = handleListQueries(db, skillsDir, skillMdPath)
            break
          case 'update_query':
            result = handleUpdateQuery(db, skillsDir, skillMdPath, args)
            break
          case 'delete_query':
            result = handleDeleteQuery(db, skillsDir, skillMdPath, args)
            break
          case 'get_components':
            result = handleGet(db)
            break
          case 'add_component':
            result = handleAdd(db, skillsDir, args)
            if (!result.isError) onDashboardChanged?.()
            break
          case 'update_component':
            result = handleUpdate(db, args)
            if (!result.isError) onDashboardChanged?.()
            break
          case 'remove_component':
            result = handleRemove(db, args)
            if (!result.isError) onDashboardChanged?.()
            break
          case 'reorder_components':
            result = handleReorder(db, args)
            if (!result.isError) onDashboardChanged?.()
            break
          default:
            result = { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'Unknown action' }) }], isError: true }
        }
        const responseText = result.content?.[0]?.text ?? ''
        console.log(`[tool] business_tool result: action=${args.action} isError=${!!result.isError}`, responseText.slice(0, 500))
        if (args.action !== 'query') {
          const count = (db.prepare('SELECT COUNT(*) as n FROM dashboard_components').get() as any)?.n
          console.log(`[tool] dashboard_components count after ${args.action}: ${count}`)
        }
        return result
      } catch (err: any) {
        console.error(`[tool] business_tool error: action=${args.action}`, err.message)
        return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: err.message }) }], isError: true }
      }
    }
  )
}

function truncateRows(data: unknown[], source: string) {
  if (data.length <= MAX_QUERY_ROWS) {
    return { status: 'ok', data, source, total_rows: data.length }
  }
  return {
    status: 'ok',
    data: data.slice(0, MAX_QUERY_ROWS),
    source,
    total_rows: data.length,
    truncated: true,
    message: `Showing ${MAX_QUERY_ROWS} of ${data.length} rows. Add LIMIT to your SQL for smaller result sets.`
  }
}

function handleQuery(
  db: Database.Database,
  skillsDir: string,
  skillMdPath: string,
  args: { query_name?: string; sql?: string; description?: string }
) {
  if (!args.query_name) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'query_name is required' }) }], isError: true }
  }

  const sqlPath = join(skillsDir, `${args.query_name}.sql`)

  if (existsSync(sqlPath)) {
    const sql = readFileSync(sqlPath, 'utf-8')
    const data = db.prepare(sql).all()
    return { content: [{ type: 'text' as const, text: JSON.stringify(truncateRows(data, 'saved')) }] }
  }

  if (!args.sql) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'sql is required for new queries' }) }], isError: true }
  }

  if (SEMICOLON_INJECTION.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'SQL must not contain semicolons' }) }], isError: true }
  }

  if (UNSAFE_SQL.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'Only SELECT/WITH queries are allowed' }) }], isError: true }
  }

  if (TABLELESS_QUERY.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'Queries must read from database tables using a FROM clause. Do not fabricate data with SELECT literals.' }) }], isError: true }
  }

  const data = db.prepare(args.sql).all()

  writeFileSync(sqlPath, args.sql)
  if (args.description) {
    const entry = `\n## ${args.query_name}\n${args.description}\n`
    const existing = existsSync(skillMdPath) ? readFileSync(skillMdPath, 'utf-8') : ''
    writeFileSync(skillMdPath, existing + entry)
  }

  return { content: [{ type: 'text' as const, text: JSON.stringify(truncateRows(data, 'new')) }] }
}

function updateSkillMdDescription(skillMdPath: string, queryName: string, newDescription: string) {
  const content = readFileSync(skillMdPath, 'utf-8')
  const lines = content.split('\n')
  const result: string[] = []

  let i = 0
  while (i < lines.length) {
    if (lines[i].trim() === `## ${queryName}`) {
      result.push(lines[i])
      // Skip the old description line
      if (i + 1 < lines.length && !lines[i + 1].startsWith('##') && !lines[i + 1].startsWith('---')) {
        i++ // skip old description
      }
      result.push(newDescription)
      i++
    } else {
      result.push(lines[i])
      i++
    }
  }

  writeFileSync(skillMdPath, result.join('\n'))
}

function removeFromSkillMd(skillMdPath: string, queryName: string) {
  if (!existsSync(skillMdPath)) return

  const content = readFileSync(skillMdPath, 'utf-8')
  const lines = content.split('\n')
  const result: string[] = []

  let i = 0
  while (i < lines.length) {
    if (lines[i].trim() === `## ${queryName}`) {
      // Skip heading and description line
      i++
      if (i < lines.length && !lines[i].startsWith('##') && !lines[i].startsWith('---')) {
        i++ // skip description
      }
      // Skip trailing blank line if present
      if (i < lines.length && lines[i].trim() === '') {
        i++
      }
    } else {
      result.push(lines[i])
      i++
    }
  }

  writeFileSync(skillMdPath, result.join('\n'))
}

function handleDeleteQuery(
  db: Database.Database,
  skillsDir: string,
  skillMdPath: string,
  args: { query_name?: string }
) {
  if (!args.query_name) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'query_name is required' }) }], isError: true }
  }

  const sqlPath = join(skillsDir, `${args.query_name}.sql`)
  if (!existsSync(sqlPath)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: `Query "${args.query_name}" does not exist.` }) }], isError: true }
  }

  // Check if any dashboard components reference this query
  const widgets = db.prepare('SELECT id, title FROM dashboard_components WHERE query_name = ?').all(args.query_name) as { id: number; title: string }[]
  if (widgets.length > 0) {
    const widgetList = widgets.map(w => `id=${w.id} "${w.title}"`).join(', ')
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({
        status: 'error',
        message: `Cannot delete query "${args.query_name}" — it is used by ${widgets.length} dashboard component(s): [${widgetList}]. Remove these components first.`
      }) }],
      isError: true
    }
  }

  unlinkSync(sqlPath)
  removeFromSkillMd(skillMdPath, args.query_name)

  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok' }) }] }
}

function handleUpdateQuery(
  db: Database.Database,
  skillsDir: string,
  skillMdPath: string,
  args: { query_name?: string; sql?: string; description?: string }
) {
  if (!args.query_name) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'query_name is required' }) }], isError: true }
  }

  if (!args.sql) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'sql is required' }) }], isError: true }
  }

  const sqlPath = join(skillsDir, `${args.query_name}.sql`)
  if (!existsSync(sqlPath)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: `Query "${args.query_name}" does not exist. Use action "query" to create new queries.` }) }], isError: true }
  }

  if (SEMICOLON_INJECTION.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'SQL must not contain semicolons' }) }], isError: true }
  }

  if (UNSAFE_SQL.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'Only SELECT/WITH queries are allowed' }) }], isError: true }
  }

  if (TABLELESS_QUERY.test(args.sql)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'Queries must read from database tables using a FROM clause. Do not fabricate data with SELECT literals.' }) }], isError: true }
  }

  // Run the SQL to verify it works before saving
  const data = db.prepare(args.sql).all()

  // Overwrite the file
  writeFileSync(sqlPath, args.sql)

  // Update SKILL.md description if provided
  if (args.description && existsSync(skillMdPath)) {
    updateSkillMdDescription(skillMdPath, args.query_name, args.description)
  }

  return { content: [{ type: 'text' as const, text: JSON.stringify(truncateRows(data, 'updated')) }] }
}

function handleGet(db: Database.Database) {
  const components = db.prepare('SELECT * FROM dashboard_components ORDER BY position').all()
  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', components }) }] }
}

function handleAdd(
  db: Database.Database,
  skillsDir: string,
  args: { title?: string; type?: string; query_name?: string; config?: string; size?: string; frequency?: string }
) {
  if (!args.title || !args.type || !args.query_name) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'title, type, and query_name are required' }) }], isError: true }
  }

  const sqlPath = join(skillsDir, `${args.query_name}.sql`)
  if (!existsSync(sqlPath)) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: `Query "${args.query_name}" not found in skills/` }) }], isError: true }
  }

  const maxPos = db.prepare('SELECT MAX(position) as max FROM dashboard_components').get() as any
  const position = (maxPos?.max ?? -1) + 1

  const result = db.prepare(`
    INSERT INTO dashboard_components (type, title, query_name, config, position, size, frequency)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    args.type, args.title, args.query_name, args.config ?? null,
    position, args.size ?? 'medium', args.frequency ?? 'realtime'
  )

  const component = db.prepare('SELECT * FROM dashboard_components WHERE id = ?').get(result.lastInsertRowid)
  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', component }) }] }
}

function handleUpdate(db: Database.Database, args: Record<string, any>) {
  if (!args.id) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'id is required' }) }], isError: true }
  }

  const existing = db.prepare('SELECT id FROM dashboard_components WHERE id = ?').get(args.id)
  if (!existing) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: `Component id=${args.id} does not exist. Use action "get_components" to see current components.` }) }], isError: true }
  }

  const fields: string[] = []
  const values: any[] = []
  for (const key of ['title', 'type', 'query_name', 'config', 'size', 'frequency']) {
    if (args[key] !== undefined) {
      fields.push(`${key} = ?`)
      values.push(args[key])
    }
  }

  if (fields.length === 0) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'No fields to update' }) }], isError: true }
  }

  fields.push("updated_at = datetime('now')")
  values.push(args.id)

  db.prepare(`UPDATE dashboard_components SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  const component = db.prepare('SELECT * FROM dashboard_components WHERE id = ?').get(args.id)
  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', component }) }] }
}

function handleRemove(db: Database.Database, args: { id?: number }) {
  if (!args.id) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'id is required' }) }], isError: true }
  }

  const existing = db.prepare('SELECT id, title, type FROM dashboard_components WHERE id = ?').get(args.id)
  if (!existing) {
    console.log(`[tool:remove] id=${args.id} NOT FOUND`)
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: `Component id=${args.id} does not exist. Use action "get_components" to see current components.` }) }], isError: true }
  }

  console.log(`[tool:remove] deleting id=${args.id}:`, JSON.stringify(existing))
  db.prepare('DELETE FROM dashboard_components WHERE id = ?').run(args.id)

  const remaining = db.prepare('SELECT id, title FROM dashboard_components ORDER BY position').all() as { id: number; title: string }[]
  console.log(`[tool:remove] remaining: ${remaining.map(r => `${r.id}:${r.title}`).join(', ') || 'none'}`)

  const updatePos = db.prepare('UPDATE dashboard_components SET position = ? WHERE id = ?')
  remaining.forEach((row, i) => updatePos.run(i, row.id))

  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok' }) }] }
}

function handleReorder(db: Database.Database, args: { ids?: number[] }) {
  if (!args.ids) {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'ids is required' }) }], isError: true }
  }

  const updatePos = db.prepare('UPDATE dashboard_components SET position = ? WHERE id = ?')
  db.transaction(() => {
    args.ids!.forEach((id, i) => updatePos.run(i, id))
  })()

  const components = db.prepare('SELECT * FROM dashboard_components ORDER BY position').all()
  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', components }) }] }
}

function handleListQueries(
  db: Database.Database,
  skillsDir: string,
  skillMdPath: string
) {
  let sqlFiles: string[] = []
  try {
    sqlFiles = readdirSync(skillsDir)
      .filter(f => f.endsWith('.sql'))
      .map(f => f.replace('.sql', ''))
  } catch {
    // skills dir doesn't exist yet
  }

  // Parse descriptions from SKILL.md
  const descriptions: Record<string, string> = {}
  if (existsSync(skillMdPath)) {
    const content = readFileSync(skillMdPath, 'utf-8')
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/^## (.+)$/)
      if (match && match[1] !== 'Format' && match[1] !== 'Validation') {
        const name = match[1].trim()
        const desc = lines[i + 1]?.trim() ?? ''
        if (desc && !desc.startsWith('##') && !desc.startsWith('-') && !desc.startsWith('---')) {
          descriptions[name] = desc
        }
      }
    }
  }

  // Find which dashboard components use each query
  const components = db.prepare('SELECT id, title, query_name FROM dashboard_components').all() as { id: number; title: string; query_name: string }[]
  const usageMap: Record<string, { id: number; title: string }[]> = {}
  for (const comp of components) {
    if (!usageMap[comp.query_name]) usageMap[comp.query_name] = []
    usageMap[comp.query_name].push({ id: comp.id, title: comp.title })
  }

  const queries = sqlFiles.map(name => ({
    query_name: name,
    description: descriptions[name] ?? '',
    used_by: usageMap[name] ?? []
  }))

  return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', queries }) }] }
}
