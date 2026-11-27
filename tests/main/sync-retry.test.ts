import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import { xeroContactsConfig } from '../../src/main/xero'
import contactsPage1 from '../fixtures/xero/contacts-page1.json'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('401 auto-retry with onUnauthorized', () => {
  it('retries with fresh headers after 401 and succeeds', async () => {
    let callCount = 0
    let unauthorizedCalled = false

    const mockFetch: typeof fetch = async (_input, init) => {
      callCount++
      const authHeader = (init?.headers as Record<string, string>)?.Authorization
      if (authHeader === 'Bearer expired-token') {
        return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
      }
      return new Response(JSON.stringify(contactsPage1), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const config = xeroContactsConfig('expired-token', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => {
      unauthorizedCalled = true
      return {
        Authorization: 'Bearer fresh-token',
        'xero-tenant-id': 'tenant-1',
        Accept: 'application/json'
      }
    }

    await syncEntity(db, config)

    expect(unauthorizedCalled).toBe(true)
    expect(callCount).toBe(2) // first 401, then retry 200
    const contacts = db.prepare('SELECT * FROM contacts').all()
    expect(contacts).toHaveLength(2)
  })

  it('throws on double-401 — retry also fails', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
    }

    const config = xeroContactsConfig('bad-token', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => ({
      Authorization: 'Bearer also-bad',
      'xero-tenant-id': 'tenant-1',
      Accept: 'application/json'
    })

    await expect(syncEntity(db, config)).rejects.toThrow('API error: 401')

    const log = db.prepare("SELECT * FROM sync_log WHERE entity = 'contacts'").get() as any
    expect(log.status).toBe('error')
  })

  it('throws immediately on non-401 errors without calling onUnauthorized', async () => {
    let unauthorizedCalled = false

    const mockFetch: typeof fetch = async () => {
      return new Response('Server Error', { status: 500, statusText: 'Internal Server Error' })
    }

    const config = xeroContactsConfig('token', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => {
      unauthorizedCalled = true
      return { Authorization: 'Bearer new', 'xero-tenant-id': 'tenant-1', Accept: 'application/json' }
    }

    await expect(syncEntity(db, config)).rejects.toThrow('API error: 500')
    expect(unauthorizedCalled).toBe(false)
  })

  it('calls onUnauthorized exactly once per 401', async () => {
    let unauthorizedCount = 0

    const mockFetch: typeof fetch = async (_input, init) => {
      const authHeader = (init?.headers as Record<string, string>)?.Authorization
      if (authHeader === 'Bearer expired') {
        return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
      }
      return new Response(JSON.stringify(contactsPage1), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const config = xeroContactsConfig('expired', 'tenant-1', mockFetch)
    config.onUnauthorized = async () => {
      unauthorizedCount++
      return {
        Authorization: 'Bearer refreshed',
        'xero-tenant-id': 'tenant-1',
        Accept: 'application/json'
      }
    }

    await syncEntity(db, config)
    expect(unauthorizedCount).toBe(1)
  })
})

describe('onProgress callback', () => {
  it('calls onProgress with syncing at start and done on success', async () => {
    const events: Array<{ service: string; entity: string; status: string }> = []

    const mockFetch: typeof fetch = async () => {
      return new Response(JSON.stringify(contactsPage1), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const config = xeroContactsConfig('token', 'tenant-1', mockFetch)
    config.onProgress = (service, entity, status) => {
      events.push({ service, entity, status })
    }

    await syncEntity(db, config)

    expect(events).toEqual([
      { service: 'xero', entity: 'contacts', status: 'syncing' },
      { service: 'xero', entity: 'contacts', status: 'done' }
    ])
  })

  it('calls onProgress with error on failure', async () => {
    const events: Array<{ service: string; entity: string; status: string }> = []

    const mockFetch: typeof fetch = async () => {
      return new Response('Error', { status: 500, statusText: 'Internal Server Error' })
    }

    const config = xeroContactsConfig('token', 'tenant-1', mockFetch)
    config.onProgress = (service, entity, status) => {
      events.push({ service, entity, status })
    }

    await expect(syncEntity(db, config)).rejects.toThrow()

    expect(events).toEqual([
      { service: 'xero', entity: 'contacts', status: 'syncing' },
      { service: 'xero', entity: 'contacts', status: 'error' }
    ])
  })
})
