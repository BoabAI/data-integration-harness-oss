import ReactECharts from 'echarts-for-react'

function formatValue(value: number, config: any): string {
  if (config.units === 'currency') {
    return new Intl.NumberFormat('en-AU', {
      style: 'currency',
      currency: config.currency_code ?? 'AUD',
      maximumFractionDigits: 0
    }).format(value)
  }
  if (config.units === 'percentage') return `${value.toFixed(1)}%`
  return new Intl.NumberFormat('en-AU').format(value)
}

function humanize(key: string): string {
  return key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

const nameStyle = { color: '#475569', fontSize: 12, fontWeight: 500 as const }

function baseOption(hasLegend: boolean) {
  return {
    grid: { left: 60, right: 20, top: hasLegend ? 40 : 20, bottom: 50 },
    tooltip: {
      trigger: 'axis' as const,
      backgroundColor: '#fff',
      borderColor: '#e2e8f0',
      textStyle: { color: '#0f172a', fontSize: 12 }
    },
    textStyle: { fontFamily: 'Inter, system-ui, sans-serif', color: '#64748b' }
  }
}

function buildAxisChartOption(type: 'bar' | 'line', data: any[], config: any) {
  const keys = Object.keys(data[0])
  const categoryKey = keys[0]
  const valueKeys = keys.slice(1)
  const hasLegend = valueKeys.length > 1

  return {
    ...baseOption(hasLegend),
    xAxis: {
      type: 'category' as const,
      data: data.map(r => r[categoryKey]),
      name: config.x_axis_label ?? humanize(categoryKey),
      nameLocation: 'center' as const,
      nameGap: 30,
      nameTextStyle: nameStyle,
      axisLine: { lineStyle: { color: '#e2e8f0' } },
      axisLabel: {
        color: '#64748b',
        rotate: data.length > 6 ? 30 : 0
      }
    },
    yAxis: {
      type: 'value' as const,
      name: config.y_axis_label ?? (valueKeys.length === 1 ? humanize(valueKeys[0]) : undefined),
      nameLocation: 'middle' as const,
      nameGap: 45,
      nameTextStyle: nameStyle,
      axisLine: { show: false },
      splitLine: { lineStyle: { color: '#e2e8f0' } },
      axisLabel: {
        color: '#64748b',
        formatter: (v: number) => formatValue(v, config)
      }
    },
    series: valueKeys.map((key, i) => ({
      type,
      name: humanize(key),
      data: data.map(r => r[key]),
      itemStyle: { color: config.color ?? '#2563eb' },
      barMaxWidth: 40,
      ...(type === 'line' ? { smooth: true, symbol: 'circle', symbolSize: 6 } : {}),
      ...(hasLegend ? { itemStyle: { color: undefined } } : {})
    })),
    ...(hasLegend ? { legend: { top: 4, left: 'center', textStyle: { color: '#64748b', fontSize: 12 } } } : {}),
    tooltip: {
      ...baseOption(hasLegend).tooltip,
      formatter: (params: any) => {
        const items = Array.isArray(params) ? params : [params]
        const header = `<div style="font-weight:600;margin-bottom:4px">${items[0].axisValue}</div>`
        const rows = items.map((p: any) =>
          `<div>${p.marker} ${p.seriesName}: ${formatValue(p.value, config)}</div>`
        ).join('')
        return header + rows
      }
    }
  }
}

function buildPieOption(data: any[], config: any) {
  const keys = Object.keys(data[0])
  const nameKey = keys[0]
  const valueKey = keys[1]
  const colors = config.colors ?? [
    '#1e3a8a', '#1e40af', '#2563eb', '#3b82f6',
    '#60a5fa', '#93c5fd', '#bfdbfe', '#cbd5e1'
  ]

  // Sort by value descending and cap at 8 slices (top 7 + "Other")
  const sorted = [...data].sort((a, b) => Number(b[valueKey]) - Number(a[valueKey]))
  let slices: { name: string; value: number }[]
  if (sorted.length <= 8) {
    slices = sorted.map(r => ({ name: String(r[nameKey]), value: Number(r[valueKey]) }))
  } else {
    const top = sorted.slice(0, 7)
    const rest = sorted.slice(7)
    const otherValue = rest.reduce((sum, r) => sum + Number(r[valueKey]), 0)
    slices = [
      ...top.map(r => ({ name: String(r[nameKey]), value: Number(r[valueKey]) })),
      { name: `Other (${rest.length})`, value: otherValue }
    ]
  }

  const total = slices.reduce((sum, s) => sum + s.value, 0)

  return {
    ...baseOption(false),
    grid: undefined,
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: '#fff',
      borderColor: '#e2e8f0',
      textStyle: { color: '#0f172a', fontSize: 12 },
      formatter: (p: any) => `${p.name}: ${formatValue(p.value, config)} (${p.percent}%)`
    },
    legend: {
      orient: 'vertical' as const,
      right: '5%',
      top: 'middle',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 10,
      textStyle: { color: '#475569', fontSize: 11, overflow: 'truncate' as const, width: 140 },
      formatter: (name: string) => {
        const slice = slices.find(s => s.name === name)
        if (!slice) return name
        const pct = total > 0 ? ((slice.value / total) * 100).toFixed(0) : '0'
        return `${name}  ${pct}%`
      }
    },
    series: [{
      type: 'pie' as const,
      radius: ['40%', '70%'],
      center: ['30%', '50%'],
      data: slices.map((s, i) => ({
        name: s.name,
        value: s.value,
        itemStyle: { color: colors[i % colors.length] }
      })),
      label: { show: false },
      labelLine: { show: false },
      emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.15)' } }
    }]
  }
}

export function BarChartView({ data, config }: { data: any[]; config: any }) {
  if (!data.length) return <span className="text-text-muted">No data</span>
  return <ReactECharts option={buildAxisChartOption('bar', data, config)} style={{ height: 280, width: '100%' }} opts={{ renderer: 'canvas' }} notMerge />
}

export function LineChartView({ data, config }: { data: any[]; config: any }) {
  if (!data.length) return <span className="text-text-muted">No data</span>
  return <ReactECharts option={buildAxisChartOption('line', data, config)} style={{ height: 280, width: '100%' }} opts={{ renderer: 'canvas' }} notMerge />
}

export function PieChartView({ data, config }: { data: any[]; config: any }) {
  if (!data.length) return <span className="text-text-muted">No data</span>
  return <ReactECharts option={buildPieOption(data, config)} style={{ height: 280, width: '100%' }} opts={{ renderer: 'canvas' }} notMerge />
}
