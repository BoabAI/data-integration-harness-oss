import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, upsertRow } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import { xeroContactsConfig, xeroInvoicesConfig } from '../../src/main/xero'

// Regression tests for the "lastInsertRowid is stale on UPDATE path" bug.
//
// upsertRow uses `INSERT ... ON CONFLICT(source, source_id) DO UPDATE`.
// When the row already exists and takes the UPDATE branch, SQLite does NOT
// update lastInsertRowid — it continues to return the rowid of the last
// real INSERT on the connection. Using that stale id as a parent rowid for
// child inserts (e.g. invoice_line_items.invoice_id) blows up with a
// FOREIGN KEY constraint failure as soon as bulk UPDATEs start landing.
//
// Symptom in the wild: force-full resync of Xero invoices fails on the
// first invoice that already existed in the DB, because contacts were just
// inserted and their rowids "leak" forward as the invoice parent id.
//
// Fix: upsertRow uses `RETURNING id` so the id comes back correctly for
// both INSERT and UPDATE branches.

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('upsertRow — RETURNING id correctness', () => {
  it('returns the existing row id on UPDATE (not a stale lastInsertRowid)', () => {
    // Seed an invoice.
    const originalId = upsertRow(db, 'invoices', 'xero', 'inv-A', {
      invoice_number: 'INV-A',
      total: 100
    })

    // Insert an UNRELATED contact so lastInsertRowid points at contacts, not invoices.
    upsertRow(db, 'contacts', 'xero', 'c-999', { name: 'Decoy Contact' })

    // Now upsert the existing invoice — this takes the UPDATE branch.
    // The returned id MUST be the invoice's rowid, not the contact's.
    const updatedId = upsertRow(db, 'invoices', 'xero', 'inv-A', {
      invoice_number: 'INV-A',
      total: 200
    })

    expect(updatedId).toBe(originalId)

    // Sanity: the FK-referencing child insert must succeed against that id.
    expect(() =>
      db.prepare(
        `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, line_amount)
         VALUES (?, 'test', 1, 200, 200)`
      ).run(updatedId)
    ).not.toThrow()
  })
})

describe('xero sync — force-full resync scenario', () => {
  it('re-syncs invoices with line items without FOREIGN KEY failures', async () => {
    const contactsPayload = {
      Contacts: [
        { ContactID: 'c-1', Name: 'Acme', ContactStatus: 'ACTIVE' },
        { ContactID: 'c-2', Name: 'Beta', ContactStatus: 'ACTIVE' },
        { ContactID: 'c-3', Name: 'Gamma', ContactStatus: 'ARCHIVED' }
      ]
    }
    const invoicesPayload = {
      Invoices: [
        {
          InvoiceID: 'inv-1',
          InvoiceNumber: 'INV-001',
          Type: 'ACCREC',
          Status: 'AUTHORISED',
          Date: '2026-04-01',
          DueDate: '2026-04-30',
          Total: 100,
          AmountDue: 100,
          Reference: 'PO-1',
          CurrencyCode: 'AUD',
          Contact: { ContactID: 'c-1', Name: 'Acme' },
          LineItems: [
            { Description: 'Widget', Quantity: 1, UnitAmount: 100, LineAmount: 100, AccountCode: '200' }
          ]
        },
        {
          InvoiceID: 'inv-2',
          InvoiceNumber: 'INV-002',
          Type: 'ACCREC',
          Status: 'AUTHORISED',
          Date: '2026-04-02',
          DueDate: '2026-05-02',
          Total: 250,
          AmountDue: 250,
          Reference: 'PO-2',
          CurrencyCode: 'AUD',
          Contact: { ContactID: 'c-2', Name: 'Beta' },
          LineItems: [
            { Description: 'Gadget', Quantity: 2, UnitAmount: 125, LineAmount: 250, AccountCode: '200' }
          ]
        }
      ]
    }

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('Contacts')) {
        return new Response(JSON.stringify(contactsPayload), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url.includes('Invoices')) {
        return new Response(JSON.stringify(invoicesPayload), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response('Not found', { status: 404 })
    }

    // First sync — all INSERTs.
    await syncEntity(db, xeroContactsConfig('t', 'tenant', mockFetch))
    await syncEntity(db, xeroInvoicesConfig('t', 'tenant', mockFetch))

    const firstInvoices = db.prepare('SELECT id, source_id FROM invoices ORDER BY source_id').all() as any[]
    const firstLineItems = db.prepare('SELECT invoice_id FROM invoice_line_items').all() as any[]
    expect(firstInvoices).toHaveLength(2)
    expect(firstLineItems).toHaveLength(2)

    // Second sync — contacts re-run first (mostly UPDATEs, possibly a new archived one),
    // then invoices (all UPDATEs). Before the fix, the invoice UPDATE branch would
    // return a stale lastInsertRowid pointing into `contacts`, the child INSERT into
    // `invoice_line_items` would reference a non-existent invoices.id, and the sync
    // would crash with FOREIGN KEY constraint failed. With the RETURNING id fix, it
    // must complete cleanly and leave line items attached to the same parents.
    await syncEntity(db, xeroContactsConfig('t', 'tenant', mockFetch))
    await expect(syncEntity(db, xeroInvoicesConfig('t', 'tenant', mockFetch))).resolves.not.toThrow()

    const secondInvoices = db.prepare('SELECT id, source_id FROM invoices ORDER BY source_id').all() as any[]
    expect(secondInvoices.map(i => i.id)).toEqual(firstInvoices.map(i => i.id))

    // Line items should be reattached to the correct parent invoices, not orphaned
    // or pointed at a contact rowid.
    const lineItems = db.prepare(
      `SELECT li.invoice_id, i.source_id AS invoice_source_id
       FROM invoice_line_items li
       JOIN invoices i ON i.id = li.invoice_id
       ORDER BY i.source_id`
    ).all() as any[]
    expect(lineItems).toHaveLength(2)
    expect(lineItems[0].invoice_source_id).toBe('inv-1')
    expect(lineItems[1].invoice_source_id).toBe('inv-2')
  })
})
