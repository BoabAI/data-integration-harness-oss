import { useState, useEffect } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from '@/components/ui/card'
import { BarChartView, LineChartView, PieChartView } from './DashboardCharts'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// Reported back to the loading screen so the user sees what's happening instead
// of a static "Loading dashboard…" while queries run sequentially.
type LoadPhase =
  | { kind: 'fetching-components' }
  | { kind: 'running-query'; index: number; total: number; title: string }
  | { kind: 'done' }

export default function Dashboard() {
  const [components, setComponents] = useState<DashboardComponent[]>([])
  const [queryResults, setQueryResults] = useState<Record<string, { data?: any[]; error?: string }>>({})
  const [loading, setLoading] = useState(true)
  const [phase, setPhase] = useState<LoadPhase>({ kind: 'fetching-components' })
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)

  useEffect(() => {
    // React.StrictMode runs effects twice in dev; without cancellation the
    // query loop fires twice and every widget logs twice. `cancelled` lets the
    // phantom mount bail at its first await boundary.
    let cancelled = false

    const loadDashboard = async () => {
      const mountedAt = performance.now()
      console.log('[dashboard] mount — fetching components')
      if (!cancelled) setPhase({ kind: 'fetching-components' })

      try {
        const comps = await window.api.getDashboardComponents()
        if (cancelled) return
        const componentsAt = performance.now()
        console.log(`[dashboard] components-loaded: ${comps.length} in ${(componentsAt - mountedAt).toFixed(0)}ms`)
        setComponents(comps)

        const results: Record<string, { data?: any[]; error?: string }> = {}
        for (let i = 0; i < comps.length; i++) {
          const comp = comps[i]
          if (cancelled) return
          setPhase({ kind: 'running-query', index: i + 1, total: comps.length, title: humanize(comp.title) })
          const startedAt = performance.now()
          console.log(`[dashboard] query-start: ${comp.query_name} (${i + 1}/${comps.length})`)
          try {
            const result = await window.api.runDashboardQuery(comp.query_name)
            if (cancelled) return
            const elapsed = (performance.now() - startedAt).toFixed(0)
            console.log(`[dashboard] query-done: ${comp.query_name}: ${result.error ?? `${result.data?.length} rows`} in ${elapsed}ms`)
            results[comp.query_name] = result
          } catch (err) {
            if (cancelled) return
            const elapsed = (performance.now() - startedAt).toFixed(0)
            console.warn(`[dashboard] query-done: ${comp.query_name} failed in ${elapsed}ms`, err)
            results[comp.query_name] = { error: 'Query failed' }
          }
        }
        if (cancelled) return
        setQueryResults(results)
        setLastUpdated(new Date())
        const totalElapsed = (performance.now() - mountedAt).toFixed(0)
        console.log(`[dashboard] all-done in ${totalElapsed}ms`)
      } catch { /* ignore */ }
      if (!cancelled) {
        setPhase({ kind: 'done' })
        setLoading(false)
      }
    }

    loadDashboard()
    const removeListener = window.api.onDashboardChanged(() => {
      if (!cancelled) {
        setLoading(true)
        loadDashboard()
      }
    })
    return () => {
      cancelled = true
      removeListener()
    }
  }, [])

  if (loading) {
    const message = phase.kind === 'fetching-components'
      ? 'Loading dashboard…'
      : phase.kind === 'running-query'
        ? `Loading ${phase.title}…`
        : 'Loading dashboard…'
    const sub = phase.kind === 'running-query'
      ? `Step ${phase.index} of ${phase.total}`
      : null

    return (
      <div className="flex flex-col items-center justify-center h-full text-text-muted gap-1">
        <span>{message}</span>
        {sub && <span className="text-xs text-text-muted/70">{sub}</span>}
      </div>
    )
  }

  if (components.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center px-8">
        <h2 className="text-xl font-bold text-text-primary mb-2">No dashboard components yet</h2>
        <p className="text-text-secondary text-sm mb-1">
          Use the chat panel to ask Claude to add components.
        </p>
        <p className="text-text-muted text-xs">
          Try: &quot;Add a number box showing total revenue&quot; or &quot;Add a table of overdue invoices&quot;
        </p>
      </div>
    )
  }

  return (
    <div className="p-6">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {components.map(comp => (
          <DashboardCard
            key={comp.id}
            component={comp}
            result={queryResults[comp.query_name]}
            lastUpdated={lastUpdated}
          />
        ))}
      </div>
    </div>
  )
}

function humanize(text: string): string {
  return text.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function formatUpdatedTime(date: Date): string {
  const day = date.getDate()
  const suffix = [null,'st','nd','rd'][day % 10 > 3 ? 0 : (day % 100 - day % 10 !== 10 ? day % 10 : 0)] ?? 'th'
  const month = date.toLocaleString('en-AU', { month: 'long' })
  const hours = date.getHours() % 12 || 12
  const minutes = date.getMinutes().toString().padStart(2, '0')
  const ampm = date.getHours() < 12 ? 'am' : 'pm'
  return `Updated: ${day}${suffix} ${month} ${hours}:${minutes} ${ampm}`
}

function DashboardCard({ component, result, lastUpdated }: { component: DashboardComponent; result?: { data?: any[]; error?: string }; lastUpdated: Date | null }) {
  const config = component.config ? JSON.parse(component.config) : {}
  const isLarge = component.size === 'large'
  const data = result?.data

  return (
    <Card className={isLarge ? 'col-span-full' : component.type === 'pie_chart' ? 'col-span-2' : ''}>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium uppercase tracking-wide text-text-muted">
          {humanize(component.title)}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {result?.error ? (
          <span className="text-sm text-text-muted">{result.error}</span>
        ) : !data || data.length === 0 ? (
          <span className="text-sm text-text-muted">No results</span>
        ) : component.type === 'number_box' ? (
          <NumberBox data={data} config={config} />
        ) : component.type === 'table' ? (
          <TableView data={data} config={config} />
        ) : component.type === 'bar_chart' ? (
          <BarChartView data={data} config={config} />
        ) : component.type === 'line_chart' ? (
          <LineChartView data={data} config={config} />
        ) : component.type === 'pie_chart' ? (
          <PieChartView data={data} config={config} />
        ) : null}
      </CardContent>
      {lastUpdated && (
        <CardFooter className="pt-0 pb-2 px-6">
          <span className="text-[10px] text-text-muted">
            {formatUpdatedTime(lastUpdated)}
          </span>
        </CardFooter>
      )}
    </Card>
  )
}

function NumberBox({ data, config }: { data: any[]; config: any }) {
  if (!data.length) return <span className="text-text-muted">--</span>

  const row = data[0]
  const raw = Object.values(row)[0]

  // If the query returned a string (e.g. name + amount), show it as-is
  if (typeof raw === 'string') {
    return (
      <div className="text-2xl font-bold font-mono tracking-tight text-text-primary">
        {raw}
      </div>
    )
  }

  const value = raw as number
  let formatted: string
  if (config.units === 'currency') {
    formatted = new Intl.NumberFormat('en-AU', {
      style: 'currency',
      currency: config.currency_code ?? 'AUD'
    }).format(value)
  } else if (config.units === 'percentage') {
    formatted = `${value.toFixed(1)}%`
  } else {
    formatted = new Intl.NumberFormat('en-AU').format(value)
  }

  // Only apply prefix/suffix for plain numbers — currency and percentage already include their symbols
  const prefix = config.units === 'currency' ? '' : (config.prefix ?? '')
  const suffix = config.units === 'percentage' ? '' : (config.suffix ?? '')

  return (
    <div className="text-2xl font-bold font-mono tracking-tight text-text-primary">
      {prefix}{formatted}{suffix}
    </div>
  )
}

function TableView({ data, config }: { data: any[]; config: any }) {
  const raw = config.columns ?? Object.keys(data[0] ?? {}).map(k => ({ key: k, label: k }))
  const columns: { key: string; label: string; align?: string; format?: string }[] =
    raw.map((col: any) => typeof col === 'string' ? { key: col, label: humanize(col) } : { ...col, label: humanize(col.label) })

  return (
    <div className="overflow-auto max-h-72">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map(col => (
              <TableHead
                key={col.key}
                className={col.align === 'right' ? 'text-right' : ''}
              >
                {col.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row, i) => (
            <TableRow key={i}>
              {columns.map(col => (
                <TableCell
                  key={col.key}
                  className={col.align === 'right' ? 'text-right' : ''}
                >
                  {col.format === 'currency'
                    ? new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(row[col.key])
                    : String(row[col.key] ?? '')}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

