import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, logSync } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import { xeroContactsConfig, xeroInvoicesConfig } from '../../src/main/xero'
import contactsPage1 from '../fixtures/xero/contacts-page1.json'
import contactsPage2 from '../fixtures/xero/contacts-page2.json'
import contactsPage2Empty from '../fixtures/xero/contacts-page2-empty.json'
import invoicesWithLineItems from '../fixtures/xero/invoices-with-lineitems.json'
import invoicesStatusChange from '../fixtures/xero/invoices-status-change.json'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('integration — full sync flow', () => {
  it('syncs contacts and invoices with correct relationships', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('Contacts') && url.includes('page=1')) {
        return new Response(JSON.stringify(contactsPage1), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url.includes('Invoices') && url.includes('page=1')) {
        return new Response(JSON.stringify(invoicesWithLineItems), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ Contacts: [], Invoices: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', mockFetch))
    await syncEntity(db, xeroInvoicesConfig('token', 'tenant-1', mockFetch))

    const contacts = db.prepare('SELECT * FROM contacts ORDER BY source_id').all() as any[]
    expect(contacts).toHaveLength(2)
    expect(contacts[0].name).toBe('Marina Bay Boats')

    const invoices = db.prepare('SELECT * FROM invoices').all() as any[]
    expect(invoices).toHaveLength(1)
    expect(invoices[0].invoice_number).toBe('INV-0042')
    expect(invoices[0].contact_source_id).toBe('c-001')

    const lineItems = db.prepare('SELECT * FROM invoice_line_items WHERE invoice_id = ?').all(invoices[0].id) as any[]
    expect(lineItems).toHaveLength(2)

    const syncLogs = db.prepare('SELECT * FROM sync_log ORDER BY id').all() as any[]
    expect(syncLogs).toHaveLength(2)
    expect(syncLogs[0].entity).toBe('contacts')
    expect(syncLogs[0].status).toBe('success')
    expect(syncLogs[1].entity).toBe('invoices')
    expect(syncLogs[1].status).toBe('success')
  })

  it('handles token expiry mid-sync — refreshes and retries', async () => {
    let callCount = 0
    const mockFetch: typeof fetch = async (_input, init) => {
      callCount++
      const auth = (init?.headers as Record<string, string>)?.Authorization
      if (auth === 'Bearer expired' && callCount === 1) {
        return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
      }
      return new Response(JSON.stringify(contactsPage1), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    const config = xeroContactsConfig('expired', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => ({
      Authorization: 'Bearer fresh',
      'xero-tenant-id': 'tenant-1',
      Accept: 'application/json'
    })

    await syncEntity(db, config)

    const contacts = db.prepare('SELECT * FROM contacts').all()
    expect(contacts).toHaveLength(2)

    const log = db.prepare("SELECT * FROM sync_log WHERE entity = 'contacts'").get() as any
    expect(log.status).toBe('success')
    expect(log.records_synced).toBe(2)
  })

  it('logs error when refresh token is also expired', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
    }

    const config = xeroContactsConfig('expired', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => {
      throw new Error('Refresh token expired')
    }

    await expect(syncEntity(db, config)).rejects.toThrow('Refresh token expired')

    // DB should not be corrupted — no partial data
    const contacts = db.prepare('SELECT * FROM contacts').all()
    expect(contacts).toHaveLength(0)
  })

  it('incremental sync sends If-Modified-Since and preserves old data', async () => {
    // First full sync
    const fullFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('page=1')) {
        return new Response(JSON.stringify(contactsPage1), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ Contacts: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', fullFetch))
    expect(db.prepare('SELECT * FROM contacts').all()).toHaveLength(2)

    // Second incremental sync — returns only new contact
    let capturedHeaders: Record<string, string> = {}
    const incrementalFetch: typeof fetch = async (input, init) => {
      capturedHeaders = { ...(init?.headers as Record<string, string>) }
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('page=1')) {
        return new Response(JSON.stringify(contactsPage2), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ Contacts: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, xeroContactsConfig('token', 'tenant-1', incrementalFetch))

    expect(capturedHeaders['If-Modified-Since']).toBeDefined()

    // All 3 contacts present — 2 from first sync + 1 from incremental
    const contacts = db.prepare('SELECT * FROM contacts ORDER BY source_id').all() as any[]
    expect(contacts).toHaveLength(3)
    expect(contacts[2].name).toBe('Pacific Yachts')
  })

  it('handles 401 mid-pagination — retries page 2 with fresh token', async () => {
    let page2Attempts = 0

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const auth = (init?.headers as Record<string, string>)?.Authorization

      if (url.includes('page=1')) {
        // Page 1: return full page (100 items needed to trigger page 2, but we use pageSize matching)
        // We need exactly pageSize=100 contacts to trigger pagination to page 2
        // Instead, let's create a response with exactly 100 contacts
        const fullPage = {
          Contacts: Array.from({ length: 100 }, (_, i) => ({
            ContactID: `bulk-${i}`,
            Name: `Contact ${i}`,
            EmailAddress: `c${i}@example.com`,
            Phones: [],
            ContactStatus: 'ACTIVE',
            FirstName: `First${i}`,
            LastName: `Last${i}`,
            AccountNumber: null
          }))
        }
        return new Response(JSON.stringify(fullPage), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }

      if (url.includes('page=2')) {
        page2Attempts++
        if (page2Attempts === 1 && auth === 'Bearer old-token') {
          return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        }
        return new Response(JSON.stringify(contactsPage2), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }

      return new Response(JSON.stringify({ Contacts: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    const config = xeroContactsConfig('old-token', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => ({
      Authorization: 'Bearer new-token',
      'xero-tenant-id': 'tenant-1',
      Accept: 'application/json'
    })

    await syncEntity(db, config)

    // 100 from page 1 + 1 from page 2 (after retry)
    const contacts = db.prepare('SELECT * FROM contacts').all()
    expect(contacts).toHaveLength(101)
    expect(page2Attempts).toBe(2) // first 401, then success
  })
})
