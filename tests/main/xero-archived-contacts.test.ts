import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import { xeroContactsConfig, xeroInvoicesConfig } from '../../src/main/xero'

// Regression tests for the "Xero contacts missing" bug.
//
// Symptom: invoices referenced 30 distinct Contact IDs but only 6 contacts
// landed in the DB, breaking every JOIN that tries to render a contact name.
//
// Root cause: Xero's GET /Contacts, when called with a `page` query param,
// defaults to ContactStatus=ACTIVE and silently drops ARCHIVED contacts —
// even though invoices happily reference archived customers/suppliers.
//
// These tests lock in the fix on two fronts:
//   1) the contacts URL must include includeArchived=true
//   2) the invoice extra_data must carry a ContactName fallback so a later
//      orphan doesn't produce a blank row in the UI

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('xero contacts sync — archived contacts', () => {
  it('requests contacts with includeArchived=true', async () => {
    const urlsRequested: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      urlsRequested.push(url)
      return new Response(JSON.stringify({ Contacts: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))

    expect(urlsRequested.length).toBeGreaterThan(0)
    for (const url of urlsRequested) {
      expect(url).toContain('includeArchived=true')
      // sanity: the page param must still be appended, not clobber the filter
      expect(url).toMatch(/[?&]page=\d+/)
    }
  })

  it('persists ARCHIVED contacts returned by Xero', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          Contacts: [
            { ContactID: 'c-active', Name: 'Active Co', ContactStatus: 'ACTIVE' },
            { ContactID: 'c-archived', Name: 'Archived Co', ContactStatus: 'ARCHIVED' }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))

    const rows = db.prepare('SELECT source_id, name FROM contacts ORDER BY source_id').all() as any[]
    expect(rows).toHaveLength(2)
    expect(rows.find(r => r.source_id === 'c-archived')?.name).toBe('Archived Co')
  })
})

describe('xero invoices sync — contact name fallback', () => {
  it('stores Contact.Name and Contact.ContactID in invoice extra_data', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          Invoices: [
            {
              InvoiceID: 'inv-1',
              InvoiceNumber: 'INV-001',
              Type: 'ACCREC',
              Status: 'AUTHORISED',
              Date: '2026-04-01',
              DueDate: '2026-04-30',
              Total: 1000,
              AmountDue: 1000,
              Reference: 'PO-42',
              CurrencyCode: 'AUD',
              Contact: { ContactID: 'c-999', Name: 'Ghost Customer Pty Ltd' },
              LineItems: []
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    await syncEntity(db, xeroInvoicesConfig('token', 'tenant-1', mockFetch))

    const inv = db.prepare('SELECT extra_data FROM invoices WHERE source_id = ?').get('inv-1') as any
    const extra = JSON.parse(inv.extra_data)
    expect(extra.ContactID).toBe('c-999')
    expect(extra.ContactName).toBe('Ghost Customer Pty Ltd')
    expect(extra.Reference).toBe('PO-42')
    expect(extra.CurrencyCode).toBe('AUD')
  })
})
