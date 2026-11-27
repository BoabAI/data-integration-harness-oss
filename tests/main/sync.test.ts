import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, logSync } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import { xeroContactsConfig, xeroInvoicesConfig, parseXeroDate } from '../../src/main/xero'
import contactsPage1 from '../fixtures/xero/contacts-page1.json'
import contactsPage2Empty from '../fixtures/xero/contacts-page2-empty.json'
import invoicesWithLineItems from '../fixtures/xero/invoices-with-lineitems.json'
import invoicesStatusChange from '../fixtures/xero/invoices-status-change.json'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

function createFixtureFetch(fixtures: Record<string, { status: number; body: any; headers?: Record<string, string> }>): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    for (const [pattern, fixture] of Object.entries(fixtures)) {
      if (url.includes(pattern)) {
        return new Response(JSON.stringify(fixture.body), {
          status: fixture.status,
          headers: { 'Content-Type': 'application/json', ...fixture.headers }
        })
      }
    }
    return new Response('Not found', { status: 404 })
  }
}

describe('parseXeroDate', () => {
  it('parses /Date(epoch)/ format', () => {
    expect(parseXeroDate('/Date(1711929600000+0000)/')).toBe('2024-04-01')
  })

  it('passes through ISO date strings', () => {
    expect(parseXeroDate('2024-04-30')).toBe('2024-04-30')
  })

  it('returns null for null input', () => {
    expect(parseXeroDate(null)).toBeNull()
  })

  it('returns null for undefined input', () => {
    expect(parseXeroDate(undefined)).toBeNull()
  })
})

describe('syncEntity — contacts', () => {
  it('syncs contacts from a single page', async () => {
    const mockFetch = createFixtureFetch({
      'Contacts?includeArchived=true&page=1': { status: 200, body: contactsPage1 }
    })

    const config = xeroContactsConfig('token', 'tenant-1', mockFetch)
    await syncEntity(db, config)

    const contacts = db.prepare('SELECT * FROM contacts ORDER BY source_id').all() as any[]
    expect(contacts).toHaveLength(2)
    expect(contacts[0].name).toBe('Marina Bay Boats')
    expect(contacts[0].phone).toBe('0312345678')
    expect(contacts[1].name).toBe('Harbour Marina')
  })

  it('upserts on re-sync — updates name, still 1 row', async () => {
    const firstSync = createFixtureFetch({
      'Contacts?includeArchived=true&page=1': { status: 200, body: contactsPage1 }
    })
    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', firstSync))

    const updatedContacts = JSON.parse(JSON.stringify(contactsPage1))
    updatedContacts.Contacts[0].Name = 'Marina Bay Updated'
    updatedContacts.Contacts = [updatedContacts.Contacts[0]]

    const secondSync = createFixtureFetch({
      'Contacts?includeArchived=true&page=1': { status: 200, body: updatedContacts }
    })
    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', secondSync))

    const rows = db.prepare("SELECT * FROM contacts WHERE source_id = 'c-001'").all() as any[]
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('Marina Bay Updated')
  })

  it('extracts DEFAULT phone from Phones array', async () => {
    const mockFetch = createFixtureFetch({
      'Contacts?includeArchived=true&page=1': { status: 200, body: contactsPage1 }
    })
    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))

    const contact = db.prepare("SELECT phone FROM contacts WHERE source_id = 'c-001'").get() as any
    expect(contact.phone).toBe('0312345678')
  })

  it('handles empty response — stops pagination, logs success', async () => {
    const mockFetch = createFixtureFetch({
      'Contacts?includeArchived=true&page=1': { status: 200, body: contactsPage2Empty }
    })
    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))

    const log = db.prepare("SELECT * FROM sync_log WHERE entity = 'contacts'").get() as any
    expect(log.status).toBe('success')
    expect(log.records_synced).toBe(0)
  })

  it('logs error on API failure (401)', async () => {
    const mockFetch = createFixtureFetch({
      'Contacts': { status: 401, body: { message: 'Unauthorized' } }
    })

    await expect(
      syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))
    ).rejects.toThrow('API error: 401')

    const log = db.prepare("SELECT * FROM sync_log WHERE entity = 'contacts'").get() as any
    expect(log.status).toBe('error')
    expect(log.error_message).toContain('401')
  })
})

describe('syncEntity — invoices', () => {
  it('syncs invoices with line items', async () => {
    const mockFetch = createFixtureFetch({
      'Invoices?page=1': { status: 200, body: invoicesWithLineItems }
    })
    await syncEntity(db, xeroInvoicesConfig('token', 'tenant-1', mockFetch))

    const invoices = db.prepare('SELECT * FROM invoices').all() as any[]
    expect(invoices).toHaveLength(1)
    expect(invoices[0].invoice_number).toBe('INV-0042')
    expect(invoices[0].status).toBe('AUTHORISED')
    expect(invoices[0].total).toBe(8200)

    const lineItems = db.prepare('SELECT * FROM invoice_line_items').all() as any[]
    expect(lineItems).toHaveLength(2)
    expect(lineItems[0].description).toBe('Hull cleaning and antifoul')
    expect(lineItems[1].unit_price).toBe(2700)
  })

  it('upsert updates invoice status (AUTHORISED → PAID)', async () => {
    const firstSync = createFixtureFetch({
      'Invoices?page=1': { status: 200, body: invoicesWithLineItems }
    })
    await syncEntity(db, xeroInvoicesConfig('token', 'tenant-1', firstSync))

    const secondSync = createFixtureFetch({
      'Invoices?page=1': { status: 200, body: invoicesStatusChange }
    })
    await syncEntity(db, xeroInvoicesConfig('token', 'tenant-1', secondSync))

    const invoice = db.prepare("SELECT * FROM invoices WHERE source_id = 'inv-001'").get() as any
    expect(invoice.status).toBe('PAID')
    expect(invoice.amount_due).toBe(0)
  })
})

describe('incremental sync', () => {
  it('passes If-Modified-Since header from last sync_log entry', async () => {
    logSync(db, 'xero', 'contacts', 'success', 2)

    let capturedHeaders: Record<string, string> = {}
    const mockFetch: typeof fetch = async (input, init) => {
      capturedHeaders = Object.fromEntries(
        Object.entries(init?.headers ?? {})
      )
      return new Response(JSON.stringify({ Contacts: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))
    expect(capturedHeaders['If-Modified-Since']).toBeDefined()
  })
})
