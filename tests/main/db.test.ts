import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  initializeSchema,
  upsertRow,
  logSync,
  getLastSuccessfulSync,
  getSetting,
  setSetting
} from '../../src/main/db'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('initializeSchema', () => {
  it('creates all expected tables', () => {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[]

    const names = tables.map(t => t.name)
    expect(names).toContain('contacts')
    expect(names).toContain('invoices')
    expect(names).toContain('invoice_line_items')
    expect(names).toContain('deals')
    expect(names).toContain('jobs')
    expect(names).toContain('job_materials')
    expect(names).toContain('job_activities')
    expect(names).toContain('entity_links')
    expect(names).toContain('sync_log')
    expect(names).toContain('dashboard_components')
  })

  it('is idempotent — calling twice does not error', () => {
    expect(() => initializeSchema(db)).not.toThrow()
  })

  it('extends jobs with ServiceM8 columns', () => {
    const cols = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]
    const names = new Set(cols.map(c => c.name))
    for (const expected of [
      'generated_job_id', 'date', 'queue_uuid', 'category_uuid',
      'work_done_description', 'payment_method', 'edit_date'
    ]) {
      expect(names).toContain(expected)
    }
  })

  it('recreates job_materials with source + job_source_id columns', () => {
    const cols = db.prepare("PRAGMA table_info(job_materials)").all() as { name: string }[]
    const names = new Set(cols.map(c => c.name))
    for (const expected of [
      'source', 'source_id', 'job_source_id', 'name', 'description',
      'quantity', 'cost', 'price', 'tax_rate', 'category'
    ]) {
      expect(names).toContain(expected)
    }
    // Legacy columns gone
    expect(names).not.toContain('job_id')
    expect(names).not.toContain('unit_cost')
  })

  it('creates quoted_jobs, active_jobs, completed_jobs views scoped to servicem8', () => {
    const views = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='view'"
    ).all() as { name: string }[]
    const names = new Set(views.map(v => v.name))
    expect(names).toContain('quoted_jobs')
    expect(names).toContain('active_jobs')
    expect(names).toContain('completed_jobs')

    // Views filter to source='servicem8' — a xero job must not appear
    upsertRow(db, 'jobs', 'xero', 'xj-1', { status: 'Work Order', job_number: 'X' })
    upsertRow(db, 'jobs', 'servicem8', 'sm-1', { status: 'Work Order', job_number: 'S' })

    const active = db.prepare('SELECT source_id FROM active_jobs').all() as { source_id: string }[]
    expect(active.map(r => r.source_id)).toEqual(['sm-1'])
  })
})

describe('upsertRow', () => {
  it('inserts a new contact', () => {
    upsertRow(db, 'contacts', 'xero', 'c-001', {
      name: 'Alice', email: 'alice@example.com', phone: '0300000000'
    })

    const row = db.prepare('SELECT * FROM contacts WHERE source_id = ?').get('c-001') as any
    expect(row.name).toBe('Alice')
    expect(row.source).toBe('xero')
    expect(row.email).toBe('alice@example.com')
  })

  it('updates on conflict (same source + source_id)', () => {
    upsertRow(db, 'contacts', 'xero', 'c-001', { name: 'Alice', email: 'old@example.com' })
    upsertRow(db, 'contacts', 'xero', 'c-001', { name: 'Alice Updated', email: 'new@example.com' })

    const rows = db.prepare('SELECT * FROM contacts WHERE source_id = ?').all('c-001')
    expect(rows).toHaveLength(1)
    expect((rows[0] as any).name).toBe('Alice Updated')
    expect((rows[0] as any).email).toBe('new@example.com')
  })

  it('allows same source_id from different sources', () => {
    upsertRow(db, 'contacts', 'xero', 'c-001', { name: 'Xero Alice' })
    upsertRow(db, 'contacts', 'hubspot', 'c-001', { name: 'HubSpot Alice' })

    const rows = db.prepare('SELECT * FROM contacts').all()
    expect(rows).toHaveLength(2)
  })

  it('returns the row id', () => {
    const id = upsertRow(db, 'contacts', 'xero', 'c-001', { name: 'Alice' })
    expect(id).toBeGreaterThan(0)
  })
})

describe('logSync', () => {
  it('logs a successful sync', () => {
    logSync(db, 'xero', 'contacts', 'success', 42)

    const row = db.prepare('SELECT * FROM sync_log').get() as any
    expect(row.service).toBe('xero')
    expect(row.entity).toBe('contacts')
    expect(row.status).toBe('success')
    expect(row.records_synced).toBe(42)
    expect(row.error_message).toBeNull()
    expect(row.completed_at).not.toBeNull()
  })

  it('logs an error sync with message', () => {
    logSync(db, 'xero', 'contacts', 'error', 0, 'Unauthorized')

    const row = db.prepare('SELECT * FROM sync_log').get() as any
    expect(row.status).toBe('error')
    expect(row.error_message).toBe('Unauthorized')
  })
})

describe('getLastSuccessfulSync', () => {
  it('returns null when no syncs exist', () => {
    const ts = getLastSuccessfulSync(db, 'xero', 'contacts')
    expect(ts).toBeNull()
  })

  it('returns the most recent successful sync timestamp', () => {
    logSync(db, 'xero', 'contacts', 'success', 10)
    logSync(db, 'xero', 'contacts', 'error', 0, 'fail')
    logSync(db, 'xero', 'contacts', 'success', 20)

    const ts = getLastSuccessfulSync(db, 'xero', 'contacts')
    expect(ts).not.toBeNull()
  })

  it('ignores other services', () => {
    logSync(db, 'hubspot', 'contacts', 'success', 5)

    const ts = getLastSuccessfulSync(db, 'xero', 'contacts')
    expect(ts).toBeNull()
  })

  it('ignores other entities', () => {
    logSync(db, 'xero', 'invoices', 'success', 5)

    const ts = getLastSuccessfulSync(db, 'xero', 'contacts')
    expect(ts).toBeNull()
  })
})

describe('app_settings + getSetting / setSetting', () => {
  it('returns null for an unset key', () => {
    expect(getSetting(db, 'invoice_source_of_truth')).toBeNull()
  })

  it('round-trips a value', () => {
    setSetting(db, 'invoice_source_of_truth', 'xero')
    expect(getSetting(db, 'invoice_source_of_truth')).toBe('xero')
  })

  it('overwrites on repeat setSetting without creating a second row', () => {
    setSetting(db, 'invoice_source_of_truth', 'xero')
    setSetting(db, 'invoice_source_of_truth', 'servicem8')
    expect(getSetting(db, 'invoice_source_of_truth')).toBe('servicem8')

    const count = db.prepare(
      "SELECT COUNT(*) AS n FROM app_settings WHERE key = 'invoice_source_of_truth'"
    ).get() as { n: number }
    expect(count.n).toBe(1)
  })

  it('keeps keys independent', () => {
    setSetting(db, 'a', '1')
    setSetting(db, 'b', '2')
    expect(getSetting(db, 'a')).toBe('1')
    expect(getSetting(db, 'b')).toBe('2')
  })
})
