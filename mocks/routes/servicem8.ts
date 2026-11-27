import { Router, type Request, type Response } from 'express'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const seedDir = join(__dirname, '..', 'seed', 'data', 'servicem8')

const caches: Record<string, any[]> = {}

function load(file: string): any[] {
  if (!caches[file]) {
    const raw = JSON.parse(readFileSync(join(seedDir, file), 'utf8')) as any[]
    caches[file] = raw.map((r) => ({
      ...r,
      edit_date: r.edit_date ?? stampDate(r.uuid ?? '')
    }))
  }
  return caches[file]
}

// Deterministic edit_date derived from uuid hash, spread across last 90 days.
// Format matches ServiceM8: `YYYY-MM-DD HH:MM:SS`.
function stampDate(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  const days = Math.abs(h) % 90
  const ms = Date.now() - days * 24 * 60 * 60 * 1000
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
}

function requireApiKey(req: Request, res: Response): boolean {
  const key = req.header('x-api-key') ?? ''
  if (!key) {
    res.status(401).json({ error: 'unauthorized' })
    return false
  }
  return true
}

interface ParsedFilter {
  active?: number
  editDateGt?: string
  malformed: boolean
}

// Handles `active eq <int>`, `edit_date gt '<ts>'`, and the two ANDed.
// Anything else marks the filter malformed -> caller returns all records.
function parseFilter(raw: string | undefined): ParsedFilter {
  if (!raw) return { malformed: false }
  const out: ParsedFilter = { malformed: false }
  const predicates = raw.split(/\s+and\s+/i).map((p) => p.trim()).filter(Boolean)
  for (const p of predicates) {
    const active = p.match(/^active\s+eq\s+(\d+)$/i)
    if (active) {
      out.active = parseInt(active[1], 10)
      continue
    }
    const edit = p.match(/^edit_date\s+gt\s+'([^']+)'$/i)
    if (edit) {
      out.editDateGt = edit[1]
      continue
    }
    return { malformed: true }
  }
  return out
}

function applyFilter(records: any[], raw: string | undefined): any[] {
  const f = parseFilter(raw)
  if (f.malformed) return records
  return records.filter((r) => {
    if (f.active != null && Number(r.active ?? 1) !== f.active) return false
    if (f.editDateGt != null && !(String(r.edit_date) > f.editDateGt)) return false
    return true
  })
}

function paginate(records: any[], topRaw: unknown, skipRaw: unknown): any[] {
  const top = Math.max(0, parseInt(String(topRaw ?? '100'), 10) || 100)
  const skip = Math.max(0, parseInt(String(skipRaw ?? '0'), 10) || 0)
  return records.slice(skip, skip + top)
}

function makeHandler(file: string) {
  return (req: Request, res: Response) => {
    if (!requireApiKey(req, res)) return
    const all = load(file)
    const filtered = applyFilter(all, req.query.$filter as string | undefined)
    res.json(paginate(filtered, req.query.$top, req.query.$skip))
  }
}

export const servicem8Router = Router()

servicem8Router.get('/api_1.0/company.json', makeHandler('clients.json'))
servicem8Router.get('/api_1.0/job.json', makeHandler('jobs.json'))
servicem8Router.get('/api_1.0/jobmaterial.json', makeHandler('jobmaterial.json'))
servicem8Router.get('/api_1.0/jobactivity.json', makeHandler('jobactivity.json'))
servicem8Router.get('/api_1.0/staff.json', makeHandler('staff.json'))
servicem8Router.get('/api_1.0/queue.json', makeHandler('queue.json'))
servicem8Router.get('/api_1.0/category.json', makeHandler('category.json'))
servicem8Router.get('/api_1.0/invoice.json', makeHandler('invoice.json'))
servicem8Router.get('/api_1.0/jobpayment.json', makeHandler('jobpayment.json'))
