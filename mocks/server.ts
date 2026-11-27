import express from 'express'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { xeroRouter } from './routes/xero'
import { servicem8Router } from './routes/servicem8'

const app = express()
const port = Number(process.env.MOCK_PORT ?? 4747)

app.use(express.json())

app.use((req, res, next) => {
  const start = Date.now()
  res.on('finish', () => {
    if (req.path === '/health') return
    // eslint-disable-next-line no-console
    console.log(`[${new Date().toISOString().slice(11, 19)}] ${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`)
  })
  next()
})

app.get('/health', (_req, res) => {
  const dataDir = join(__dirname, 'seed', 'data')
  let seedLoaded = false
  if (existsSync(dataDir)) {
    const walk = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full))
        else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full)
      }
      return out
    }
    seedLoaded = walk(dataDir).length > 0
  }
  res.json({ ok: true, seedLoaded })
})

app.use('/xero', xeroRouter)
app.use('/servicem8', servicem8Router)

app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`Mock server listening on http://localhost:${port}`)
})
