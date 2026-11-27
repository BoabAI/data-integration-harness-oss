import express, { Router, type Request, type Response } from 'express'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PAGE_SIZE = 100
const TENANT_ID = 'mock-tenant-0001'

const seedDir = join(__dirname, '..', 'seed', 'data', 'xero')

let contactsCache: any[] | null = null
let invoicesCache: any[] | null = null

function loadContacts(): any[] {
  if (!contactsCache) {
    const raw = JSON.parse(readFileSync(join(seedDir, 'contacts.json'), 'utf8'))
    contactsCache = (raw.Contacts ?? []).map((c: any) => ({
      ...c,
      UpdatedDateUTC: stampDate(c.ContactID)
    }))
  }
  return contactsCache
}

function loadInvoices(): any[] {
  if (!invoicesCache) {
    const raw = JSON.parse(readFileSync(join(seedDir, 'invoices.json'), 'utf8'))
    invoicesCache = (raw.Invoices ?? []).map((i: any) => ({
      ...i,
      UpdatedDateUTC: stampDate(i.InvoiceID)
    }))
  }
  return invoicesCache
}

// Deterministic UpdatedDateUTC derived from the record id, spread across the
// last 90 days so If-Modified-Since filtering is meaningful but stable.
function stampDate(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  const days = Math.abs(h) % 90
  const ms = Date.now() - days * 24 * 60 * 60 * 1000
  return `/Date(${ms})/`
}

function parseStampedDate(s: string): number {
  const m = s.match(/\/Date\((\d+)/)
  return m ? parseInt(m[1], 10) : NaN
}

function paginate<T>(arr: T[], pageStr: unknown): T[] {
  const page = Math.max(1, parseInt(String(pageStr ?? '1'), 10) || 1)
  const start = (page - 1) * PAGE_SIZE
  return arr.slice(start, start + PAGE_SIZE)
}

function requireBearer(req: Request, res: Response): boolean {
  const auth = req.header('authorization') ?? ''
  if (!auth.toLowerCase().startsWith('bearer ') || auth.length <= 7) {
    res.status(401).json({ error: 'unauthorized' })
    return false
  }
  return true
}

function requireTenant(req: Request, res: Response): boolean {
  if (!req.header('xero-tenant-id')) {
    res.status(401).json({ error: 'missing xero-tenant-id' })
    return false
  }
  return true
}

function applyIfModifiedSince<T extends { UpdatedDateUTC: string }>(
  records: T[],
  header: string | undefined
): T[] {
  if (!header) return records
  const since = Date.parse(header)
  if (isNaN(since)) return records
  return records.filter(r => {
    const updated = parseStampedDate(r.UpdatedDateUTC)
    return isNaN(updated) ? true : updated >= since
  })
}

export const xeroRouter = Router()

xeroRouter.use(express.urlencoded({ extended: false }))

xeroRouter.get('/api.xro/2.0/Contacts', (req, res) => {
  if (!requireBearer(req, res)) return
  if (!requireTenant(req, res)) return
  const filtered = applyIfModifiedSince(loadContacts(), req.header('if-modified-since'))
  res.json({ Contacts: paginate(filtered, req.query.page) })
})

xeroRouter.get('/api.xro/2.0/Invoices', (req, res) => {
  if (!requireBearer(req, res)) return
  if (!requireTenant(req, res)) return
  const filtered = applyIfModifiedSince(loadInvoices(), req.header('if-modified-since'))
  res.json({ Invoices: paginate(filtered, req.query.page) })
})

xeroRouter.get('/connections', (req, res) => {
  if (!requireBearer(req, res)) return
  const now = new Date().toISOString()
  res.json([
    {
      id: 'mock-connection-0001',
      tenantId: TENANT_ID,
      tenantType: 'ORGANISATION',
      tenantName: 'Mock Co',
      createdDateUtc: now,
      updatedDateUtc: now
    }
  ])
})

xeroRouter.post('/connect/token', (_req, res) => {
  res.json({
    access_token: 'mock-access-token',
    refresh_token: 'mock-refresh-token',
    expires_in: 1800,
    token_type: 'Bearer',
    scope: 'offline_access accounting.contacts accounting.transactions'
  })
})
