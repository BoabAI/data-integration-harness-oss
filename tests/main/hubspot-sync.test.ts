import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, logSync } from '../../src/main/db'
import { searchEntity } from '../../src/main/search-sync'
import {
  hubspotCompaniesConfig,
  hubspotContactsConfig,
  hubspotDealsConfig,
  syncHubSpotAssociations
} from '../../src/main/hubspot'
import companiesFixture from '../fixtures/hubspot/companies.json'
import contactsFixture from '../fixtures/hubspot/contacts.json'
import contactsPage2Fixture from '../fixtures/hubspot/contacts-page2.json'
import dealsFixture from '../fixtures/hubspot/deals.json'
import contactAssociations from '../fixtures/hubspot/associations-contacts-companies.json'
import dealAssociations from '../fixtures/hubspot/associations-deals-companies.json'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

// HubSpot search endpoints are POST. Match on URL pattern like the GET tests did;
// strip the cursor-chasing fixtures of the `paging.next.after` block that would
// otherwise loop forever.
function stripPaging(fixture: any): any {
  const { paging, ...rest } = fixture
  return rest
}

function createSearchFetch(
  fixtures: Record<string, { status: number; body: any }>
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = init?.method ?? 'GET'
    for (const [pattern, fixture] of Object.entries(fixtures)) {
      if (url.includes(pattern) && method === 'POST') {
        return new Response(JSON.stringify(fixture.body), {
          status: fixture.status,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    }
    return new Response('Not found', { status: 404 })
  }
}

describe('hubspotCompaniesConfig (search API)', () => {
  it('syncs 2 companies from fixture', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/companies/search': { status: 200, body: companiesFixture }
    })

    const config = hubspotCompaniesConfig('test-token', mockFetch)
    await searchEntity(db, config)

    const companies = db.prepare('SELECT * FROM companies ORDER BY source_id').all() as any[]
    expect(companies).toHaveLength(2)

    expect(companies[0].source).toBe('hubspot')
    expect(companies[0].source_id).toBe('301')
    expect(companies[0].name).toBe('Quandong Solar Pty Ltd')
    expect(companies[0].domain).toBe('quandongsolar.example.com')
    expect(companies[0].industry).toBe('Renewable Energy')
  })

  it('posts to the /search endpoint with a body (not GET)', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = typeof input === 'string' ? input : input.toString()
      capturedMethod = init?.method ?? 'GET'
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotCompaniesConfig('test-token', mockFetch))

    expect(capturedMethod).toBe('POST')
    expect(capturedUrl).toContain('/crm/v3/objects/companies/search')
  })
})

describe('hubspotContactsConfig (search API)', () => {
  it('syncs 3 contacts and assembles name from firstname + lastname', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/contacts/search': {
        status: 200,
        body: stripPaging(contactsFixture)
      }
    })

    const config = hubspotContactsConfig('test-token', mockFetch)
    await searchEntity(db, config)

    const contacts = db.prepare('SELECT * FROM contacts ORDER BY source_id').all() as any[]
    expect(contacts).toHaveLength(3)

    expect(contacts[0].name).toBe('Sarah Chen')
    expect(contacts[0].email).toBe('sarah@example.com')
    expect(contacts[1].name).toBe('James Murray')
  })

  it('handles missing lastname — uses first name only', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/contacts/search': {
        status: 200,
        body: stripPaging(contactsFixture)
      }
    })

    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    const emma = db.prepare("SELECT * FROM contacts WHERE source_id = '103'").get() as any
    expect(emma.name).toBe('Emma')
  })

  it('paginates using the `after` cursor from paging.next.after', async () => {
    let callCount = 0
    const mockFetch: typeof fetch = async (input, init) => {
      callCount++
      const body = init?.body ? JSON.parse(init.body as string) : {}
      if (body.after === '103') {
        return new Response(JSON.stringify(contactsPage2Fixture), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify(contactsFixture), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    const contacts = db.prepare('SELECT * FROM contacts ORDER BY source_id').all() as any[]
    expect(contacts).toHaveLength(4)
    expect(contacts[3].source_id).toBe('104')
    expect(contacts[3].name).toBe('Rick Torres')
    expect(callCount).toBe(2)
  })

  it('logs error on 401', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/contacts/search': { status: 401, body: { message: 'Unauthorized' } }
    })

    await expect(
      searchEntity(db, hubspotContactsConfig('bad-token', mockFetch))
    ).rejects.toThrow('API error: 401')

    const log = db.prepare("SELECT * FROM sync_log WHERE entity = 'contacts'").get() as any
    expect(log.status).toBe('error')
    expect(log.error_message).toContain('401')
  })
})

describe('hubspotDealsConfig (search API)', () => {
  it('syncs 3 deals with correct field mapping', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/deals/search': { status: 200, body: dealsFixture }
    })

    await searchEntity(db, hubspotDealsConfig('test-token', mockFetch))

    const deals = db.prepare('SELECT * FROM deals ORDER BY source_id').all() as any[]
    expect(deals).toHaveLength(3)
    expect(deals[0].deal_name).toBe('Quandong Solar \u2014 Predictive Maintenance')
    expect(deals[0].deal_stage).toBe('closedwon')
    expect(deals[0].amount).toBe(28000)
    expect(deals[0].close_date).toBe('2026-02-28')
  })

  it('handles null amount and closedate', async () => {
    const mockFetch = createSearchFetch({
      'crm/v3/objects/deals/search': { status: 200, body: dealsFixture }
    })

    await searchEntity(db, hubspotDealsConfig('test-token', mockFetch))

    const deal = db.prepare("SELECT * FROM deals WHERE source_id = '203'").get() as any
    expect(deal.amount).toBeNull()
    expect(deal.close_date).toBeNull()
  })
})

describe('incremental behavior', () => {
  it('first sync sends no filterGroups (full sync)', async () => {
    let capturedBody: any = null
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = init?.body ? JSON.parse(init.body as string) : null
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotCompaniesConfig('test-token', mockFetch))

    expect(capturedBody).not.toBeNull()
    expect(capturedBody.filterGroups).toBeUndefined()
    expect(capturedBody.sorts?.[0]?.propertyName).toBe('hs_lastmodifieddate')
  })

  it('second sync sends a GT filter on hs_lastmodifieddate (unix ms)', async () => {
    logSync(db, 'hubspot', 'companies', 'success', 2)

    let capturedBody: any = null
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = init?.body ? JSON.parse(init.body as string) : null
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotCompaniesConfig('test-token', mockFetch))

    expect(capturedBody.filterGroups).toHaveLength(1)
    const filter = capturedBody.filterGroups[0].filters[0]
    expect(filter.propertyName).toBe('hs_lastmodifieddate')
    expect(filter.operator).toBe('GT')
    expect(filter.value).toMatch(/^\d{13}$/) // 13-digit unix ms
    expect(Number(filter.value)).toBeGreaterThan(Date.parse('2020-01-01'))
  })

  it('contacts config uses `lastmodifieddate` (no hs_ prefix)', async () => {
    logSync(db, 'hubspot', 'contacts', 'success', 1)

    let capturedBody: any = null
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = init?.body ? JSON.parse(init.body as string) : null
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    expect(capturedBody.sorts[0].propertyName).toBe('lastmodifieddate')
    expect(capturedBody.filterGroups[0].filters[0].propertyName).toBe('lastmodifieddate')
  })
})

describe('syncHubSpotAssociations', () => {
  it('links contacts and deals to companies via associations API', async () => {
    const mockSyncFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (init?.method === 'POST' && url.includes('objects/companies/search')) {
        return new Response(JSON.stringify(companiesFixture), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (init?.method === 'POST' && url.includes('objects/contacts/search')) {
        return new Response(JSON.stringify(stripPaging(contactsFixture)), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (init?.method === 'POST' && url.includes('objects/deals/search')) {
        return new Response(JSON.stringify(dealsFixture), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotCompaniesConfig('test-token', mockSyncFetch))
    await searchEntity(db, hubspotContactsConfig('test-token', mockSyncFetch))
    await searchEntity(db, hubspotDealsConfig('test-token', mockSyncFetch))

    const mockAssocFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('associations/contacts/companies')) {
        return new Response(JSON.stringify(contactAssociations), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url.includes('associations/deals/companies')) {
        return new Response(JSON.stringify(dealAssociations), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response('Not found', { status: 404 })
    }

    await syncHubSpotAssociations(db, 'test-token', mockAssocFetch)

    const company301 = db.prepare("SELECT id FROM companies WHERE source = 'hubspot' AND source_id = '301'").get() as any
    const company302 = db.prepare("SELECT id FROM companies WHERE source = 'hubspot' AND source_id = '302'").get() as any

    const contact101 = db.prepare("SELECT company_id FROM contacts WHERE source = 'hubspot' AND source_id = '101'").get() as any
    expect(contact101.company_id).toBe(company301.id)

    const contact102 = db.prepare("SELECT company_id FROM contacts WHERE source = 'hubspot' AND source_id = '102'").get() as any
    expect(contact102.company_id).toBe(company302.id)

    const deal201 = db.prepare("SELECT company_id FROM deals WHERE source = 'hubspot' AND source_id = '201'").get() as any
    expect(deal201.company_id).toBe(company301.id)
  })
})
