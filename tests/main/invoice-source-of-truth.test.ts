import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, upsertRow } from '../../src/main/db'
import {
  detectInvoiceConflicts,
  rebuildInvoicesUnifiedView,
  getInvoiceSourceOfTruth,
  setInvoiceSourceOfTruth
} from '../../src/main/invoice-source-of-truth'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

function insertInvoice(
  source: 'xero' | 'servicem8',
  sourceId: string,
  data: Record<string, unknown>
): void {
  upsertRow(db, 'invoices', source, sourceId, data)
}

describe('detectInvoiceConflicts', () => {
  it('returns empty when invoices exist in only one system', () => {
    insertInvoice('servicem8', 'sm-1', { invoice_number: 'INV-1' })
    insertInvoice('servicem8', 'sm-2', { invoice_number: 'INV-2' })
    expect(detectInvoiceConflicts(db)).toEqual([])
  })

  it('detects a conflict via the servicem8_uuid stamp on Xero extra_data', () => {
    insertInvoice('servicem8', 'sm-uuid-1', { invoice_number: 'INV-1' })
    insertInvoice('xero', 'xero-abc', {
      invoice_number: 'XERO-INV-1',  // Different human-facing number
      extra_data: JSON.stringify({ servicem8_uuid: 'sm-uuid-1' })
    })

    const conflicts = detectInvoiceConflicts(db)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({
      servicem8_source_id: 'sm-uuid-1',
      xero_source_id: 'xero-abc'
    })
  })

  it('detects a conflict via matching invoice_number even without the stamp', () => {
    insertInvoice('servicem8', 'sm-2', { invoice_number: 'INV-777' })
    insertInvoice('xero', 'xero-2', { invoice_number: 'INV-777' })

    const conflicts = detectInvoiceConflicts(db)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].invoice_number).toBe('INV-777')
  })

  it('ignores unrelated invoices (same system, different numbers)', () => {
    insertInvoice('servicem8', 'sm-3', { invoice_number: 'INV-3' })
    insertInvoice('xero', 'xero-3', { invoice_number: 'INV-OTHER' })
    expect(detectInvoiceConflicts(db)).toEqual([])
  })

  it('does not conflict-match on null invoice_number', () => {
    // Both have null invoice_number — must NOT report as a conflict
    // (otherwise every Xero+SM8 draft would falsely pair up).
    insertInvoice('servicem8', 'sm-null', { invoice_number: null })
    insertInvoice('xero', 'xero-null', { invoice_number: null })
    expect(detectInvoiceConflicts(db)).toEqual([])
  })
})

describe('rebuildInvoicesUnifiedView', () => {
  function setupConflictFixture(): void {
    // Pair 1: SM8 sm-1 ↔ Xero xero-1 via servicem8_uuid stamp.
    insertInvoice('servicem8', 'sm-1', { invoice_number: 'INV-1', total: 100 })
    insertInvoice('xero', 'xero-1', {
      invoice_number: 'INV-1-XERO',
      total: 110,
      extra_data: JSON.stringify({ servicem8_uuid: 'sm-1' })
    })
    // Pair 2: SM8 sm-2 ↔ Xero xero-2 via invoice_number match.
    insertInvoice('servicem8', 'sm-2', { invoice_number: 'INV-2', total: 200 })
    insertInvoice('xero', 'xero-2', { invoice_number: 'INV-2', total: 220 })
    // Orphans (no conflict) — must appear in the view regardless of choice.
    insertInvoice('servicem8', 'sm-solo', { invoice_number: 'INV-ONLY-SM', total: 50 })
    insertInvoice('xero', 'xero-solo', { invoice_number: 'INV-ONLY-XERO', total: 75 })
  }

  it('with null source-of-truth, shows every invoice', () => {
    setupConflictFixture()
    rebuildInvoicesUnifiedView(db, null)
    const rows = db.prepare('SELECT source_id FROM invoices_unified ORDER BY source_id').all() as any[]
    expect(rows.map(r => r.source_id).sort()).toEqual(
      ['sm-1', 'sm-2', 'sm-solo', 'xero-1', 'xero-2', 'xero-solo'].sort()
    )
  })

  it('with source-of-truth=xero, hides SM8 rows that conflict but keeps SM8 orphans', () => {
    setupConflictFixture()
    rebuildInvoicesUnifiedView(db, 'xero')
    const ids = (db.prepare('SELECT source, source_id FROM invoices_unified').all() as any[])
      .map(r => `${r.source}:${r.source_id}`).sort()
    expect(ids).toEqual([
      'servicem8:sm-solo',
      'xero:xero-1',
      'xero:xero-2',
      'xero:xero-solo'
    ])
  })

  it('with source-of-truth=servicem8, hides Xero conflict rows but keeps Xero orphans', () => {
    setupConflictFixture()
    rebuildInvoicesUnifiedView(db, 'servicem8')
    const ids = (db.prepare('SELECT source, source_id FROM invoices_unified').all() as any[])
      .map(r => `${r.source}:${r.source_id}`).sort()
    expect(ids).toEqual([
      'servicem8:sm-1',
      'servicem8:sm-2',
      'servicem8:sm-solo',
      'xero:xero-solo'
    ])
  })

  it('is idempotent — calling twice produces the same view', () => {
    setupConflictFixture()
    rebuildInvoicesUnifiedView(db, 'xero')
    rebuildInvoicesUnifiedView(db, 'xero')
    const count = db.prepare('SELECT COUNT(*) AS n FROM invoices_unified').get() as { n: number }
    expect(count.n).toBe(4)
  })

  it('survives switching source-of-truth mid-session', () => {
    setupConflictFixture()
    rebuildInvoicesUnifiedView(db, 'xero')
    expect(db.prepare('SELECT COUNT(*) AS n FROM invoices_unified').get()).toMatchObject({ n: 4 })

    rebuildInvoicesUnifiedView(db, 'servicem8')
    const ids = (db.prepare('SELECT source, source_id FROM invoices_unified').all() as any[])
      .map(r => `${r.source}:${r.source_id}`).sort()
    expect(ids).toEqual([
      'servicem8:sm-1',
      'servicem8:sm-2',
      'servicem8:sm-solo',
      'xero:xero-solo'
    ])
  })
})

describe('getInvoiceSourceOfTruth / setInvoiceSourceOfTruth', () => {
  it('returns null when never set', () => {
    expect(getInvoiceSourceOfTruth(db)).toBeNull()
  })

  it('persists the choice and updates the view atomically', () => {
    insertInvoice('servicem8', 'sm-x', { invoice_number: 'X' })
    insertInvoice('xero', 'xero-x', { invoice_number: 'X' })

    setInvoiceSourceOfTruth(db, 'xero')
    expect(getInvoiceSourceOfTruth(db)).toBe('xero')

    const rows = db.prepare('SELECT source FROM invoices_unified').all() as { source: string }[]
    // SM8 row was hidden because xero won; only the Xero row should remain.
    expect(rows).toEqual([{ source: 'xero' }])
  })

  it('ignores garbage values written directly to the setting', () => {
    // If someone manually wrote a bad value into app_settings, the reader
    // should return null rather than propagate the junk.
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('invoice_source_of_truth', 'hubspot')`).run()
    expect(getInvoiceSourceOfTruth(db)).toBeNull()
  })
})
