import { useState, useRef, useEffect, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Textarea } from '@/components/ui/textarea'
import { Wrench, Check } from 'lucide-react'

interface Message {
  role: 'user' | 'assistant'
  content: string
  thinking?: string
  toolCalls?: string[]
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}m ${s.toString().padStart(2, '0')}s`
}

function useElapsedTimer(running: boolean): number {
  const [elapsed, setElapsed] = useState(0)
  const startRef = useRef(0)

  useEffect(() => {
    if (!running) {
      setElapsed(0)
      return
    }
    startRef.current = Date.now()
    setElapsed(0)
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000))
    }, 1000)
    return () => clearInterval(id)
  }, [running])

  return elapsed
}

export default function Chat() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [expandedThinking, setExpandedThinking] = useState<Set<number>>(new Set())
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textBufferRef = useRef('')
  const thinkingBufferRef = useRef('')
  const rafRef = useRef<number | null>(null)
  const elapsed = useElapsedTimer(loading)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Only flushes thinking — text is held back until response is complete
  const flushThinking = useCallback(() => {
    rafRef.current = null
    const thinkingChunk = thinkingBufferRef.current
    thinkingBufferRef.current = ''
    if (!thinkingChunk) return

    setMessages(prev => {
      const updated = [...prev]
      const last = updated[updated.length - 1]
      if (last.role === 'assistant') {
        updated[updated.length - 1] = {
          ...last,
          thinking: (last.thinking ?? '') + thinkingChunk
        }
      }
      return updated
    })
  }, [])

  const toggleThinking = (index: number) => {
    setExpandedThinking(prev => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  const handleSend = async () => {
    const question = input.trim()
    if (!question || loading) return

    setInput('')
    setMessages(prev => [...prev, { role: 'user', content: question }])
    setLoading(true)
    textBufferRef.current = ''
    thinkingBufferRef.current = ''

    try {
      setMessages(prev => [...prev, { role: 'assistant', content: '', thinking: '', toolCalls: [] }])

      const removeListener = window.api.onAIChunk((chunk) => {
        if (chunk.type === 'thinking') {
          thinkingBufferRef.current += chunk.text
          if (!rafRef.current) {
            rafRef.current = requestAnimationFrame(flushThinking)
          }
        } else if (chunk.type === 'text') {
          // Buffer text — don't flush to UI until response is complete
          textBufferRef.current += chunk.text
        } else if (chunk.type === 'tool_use') {
          // Show tool calls immediately
          setMessages(prev => {
            const updated = [...prev]
            const last = updated[updated.length - 1]
            if (last.role === 'assistant') {
              updated[updated.length - 1] = {
                ...last,
                toolCalls: [...(last.toolCalls ?? []), chunk.text]
              }
            }
            return updated
          })
        }
      })

      const result = await window.api.askAI(question)
      removeListener()

      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }

      // Flush any remaining thinking
      flushThinking()

      if (!result.success) {
        setMessages(prev => {
          const updated = [...prev]
          updated[updated.length - 1] = {
            ...updated[updated.length - 1],
            content: `Error: ${result.error ?? 'Unknown error'}`
          }
          return updated
        })
      } else {
        // Paste the full response all at once
        const finalText = textBufferRef.current || result.response || ''
        textBufferRef.current = ''
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last.role === 'assistant') {
            updated[updated.length - 1] = {
              ...last,
              content: finalText
            }
          }
          return updated
        })
      }
    } catch {
      setMessages(prev => {
        const updated = [...prev]
        updated[updated.length - 1] = {
          ...updated[updated.length - 1],
          content: 'Failed to reach Claude. Check your connection.'
        }
        return updated
      })
    } finally {
      setLoading(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0 min-w-0 overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-card-border">
        <span className="w-2 h-2 rounded-full bg-success" />
        <span className="text-sm font-semibold text-text-secondary">Chat</span>
      </div>

      {/* Messages */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 flex flex-col gap-3">
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <p className="text-sm font-medium text-text-secondary mb-1">Ask about your business</p>
            <p className="text-xs text-text-muted">
              Try: &quot;Who owes us the most?&quot; or &quot;Add a revenue chart&quot;
            </p>
          </div>
        )}
        {messages.map((msg, i) => {
          const isLastAssistant = loading && i === messages.length - 1 && msg.role === 'assistant'
          const hasThinking = msg.thinking && msg.thinking.trim()
          const isThinkingActive = isLastAssistant && !msg.content
          const userToggled = expandedThinking.has(i)
          const isExpanded = isThinkingActive ? !userToggled : userToggled
          const hasToolCalls = msg.toolCalls && msg.toolCalls.length > 0

          // User message
          if (msg.role === 'user') {
            return (
              <div key={i} className="flex justify-end">
                <div className="max-w-[88%] bg-primary text-primary-foreground rounded-xl rounded-br-sm px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
                  {msg.content}
                </div>
              </div>
            )
          }

          // Hide empty assistant messages (no content, no thinking, no tool calls, not loading)
          if (!msg.content && !hasThinking && !hasToolCalls && !isLastAssistant) return null

          // Assistant message
          return (
            <div key={i} className="flex min-w-0 justify-start">
              <div className="max-w-[88%] min-w-0 flex flex-col gap-1.5">
                {/* Working indicator — visible while loading, no thinking or tool calls yet */}
                {isLastAssistant && !msg.content && !hasThinking && !hasToolCalls && (
                  <div className="flex items-center gap-1.5 text-xs text-text-muted px-1">
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-slate-300 animate-pulse" />
                    <span>Working</span>
                    <span className="flex gap-0.5">
                      <span className="animate-bounce [animation-delay:0ms]">.</span>
                      <span className="animate-bounce [animation-delay:150ms]">.</span>
                      <span className="animate-bounce [animation-delay:300ms]">.</span>
                    </span>
                    {elapsed > 0 && (
                      <span className="ml-1 tabular-nums text-text-muted/60">{formatElapsed(elapsed)}</span>
                    )}
                  </div>
                )}

                {/* Thinking & tool calls — collapsible work log */}
                {(hasThinking || hasToolCalls) && (() => {
                  const isActive = isLastAssistant && !msg.content
                  return (
                    <>
                      <button
                        onClick={() => toggleThinking(i)}
                        className="flex items-center gap-1.5 text-xs text-text-muted hover:text-text-secondary transition-colors self-start"
                      >
                        <span className={`transition-transform ${isExpanded ? 'rotate-90' : ''}`}>
                          &#9654;
                        </span>
                        {hasToolCalls ? 'Working' : 'Thinking'}
                        {isActive && (
                          <>
                            <span className="flex gap-0.5">
                              <span className="animate-bounce [animation-delay:0ms]">.</span>
                              <span className="animate-bounce [animation-delay:150ms]">.</span>
                              <span className="animate-bounce [animation-delay:300ms]">.</span>
                            </span>
                            {elapsed > 0 && (
                              <span className="ml-1 tabular-nums text-text-muted/60">{formatElapsed(elapsed)}</span>
                            )}
                          </>
                        )}
                      </button>
                      {isExpanded && (
                        <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-text-muted leading-relaxed max-h-48 overflow-y-auto flex flex-col gap-1.5">
                          {/* Thinking text */}
                          {hasThinking && (
                            <div className="whitespace-pre-wrap">
                              {msg.thinking}
                              {isActive && !hasToolCalls && (
                                <span className="inline-block w-1 h-3 bg-slate-300 animate-pulse ml-0.5 align-text-bottom rounded-sm" />
                              )}
                            </div>
                          )}
                          {/* Tool calls */}
                          {hasToolCalls && (
                            <div className="flex flex-col gap-1">
                              {hasThinking && <div className="border-t border-slate-200 my-0.5" />}
                              {msg.toolCalls!.map((call, j) => {
                                const isDone = !isLastAssistant
                                return (
                                  <div key={j} className="flex items-center gap-2">
                                    <Wrench className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{call}</span>
                                    {isDone ? (
                                      <Check className="w-3 h-3 shrink-0 text-emerald-500" />
                                    ) : (
                                      <span className="w-1.5 h-1.5 shrink-0 rounded-full bg-amber-400 animate-pulse" />
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )
                })()}

                {/* Main response — pasted all at once after completion */}
                {msg.content && (
                  <div
                    className="bg-slate-100 text-slate-700 rounded-xl rounded-bl-sm px-3.5 py-2.5 text-sm leading-relaxed prose prose-sm prose-slate max-w-none break-words [overflow-wrap:anywhere] overflow-x-auto animate-[fadeIn_300ms_ease-in]"
                  >
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                  </div>
                )}
              </div>
            </div>
          )
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="shrink-0 p-3 border-t border-card-border">
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about your business..."
          rows={1}
          className="resize-none bg-background text-sm"
          disabled={loading}
        />
      </div>
    </div>
  )
}
