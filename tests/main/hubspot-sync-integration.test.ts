import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import { searchEntity } from '../../src/main/search-sync'
import { hubspotCompaniesConfig, hubspotContactsConfig, hubspotDealsConfig, syncHubSpotAssociations } from '../../src/main/hubspot'
import companiesFixture from '../fixtures/hubspot/companies.json'
import contactsFixture from '../fixtures/hubspot/contacts.json'
import dealsFixture from '../fixtures/hubspot/deals.json'
import assocContactsCompanies from '../fixtures/hubspot/associations-contacts-companies.json'
import assocDealsCompanies from '../fixtures/hubspot/associations-deals-companies.json'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

function stripPaging(fixture: any): any {
  const { paging, ...rest } = fixture
  return rest
}

describe('integration — full HubSpot sync flow (search API)', () => {
  it('syncs companies, contacts, deals, and associations end-to-end', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'

      if (method === 'POST' && url.includes('objects/companies/search')) {
        return new Response(JSON.stringify(companiesFixture), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (method === 'POST' && url.includes('objects/contacts/search')) {
        return new Response(JSON.stringify(stripPaging(contactsFixture)), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (method === 'POST' && url.includes('objects/deals/search')) {
        return new Response(JSON.stringify(dealsFixture), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }

      if (method === 'POST' && url.includes('contacts/companies')) {
        return new Response(JSON.stringify(assocContactsCompanies), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      if (method === 'POST' && url.includes('deals/companies')) {
        return new Response(JSON.stringify(assocDealsCompanies), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }

      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotCompaniesConfig('test-token', mockFetch))
    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))
    await searchEntity(db, hubspotDealsConfig('test-token', mockFetch))
    await syncHubSpotAssociations(db, 'test-token', mockFetch)

    const companies = db.prepare('SELECT * FROM companies ORDER BY source_id').all() as any[]
    expect(companies).toHaveLength(2)
    expect(companies[0].name).toBe('Quandong Solar Pty Ltd')

    const contacts = db.prepare("SELECT * FROM contacts WHERE source = 'hubspot' ORDER BY source_id").all() as any[]
    expect(contacts).toHaveLength(3)
    expect(contacts[0].name).toBe('Sarah Chen')

    const deals = db.prepare("SELECT * FROM deals WHERE source = 'hubspot' ORDER BY source_id").all() as any[]
    expect(deals).toHaveLength(3)
    expect(deals[0].deal_name).toBe('Quandong Solar \u2014 Predictive Maintenance')

    const linkedContact = db.prepare(`
      SELECT c.name, co.name as company_name
      FROM contacts c JOIN companies co ON c.company_id = co.id
      WHERE c.source_id = '101' AND c.source = 'hubspot'
    `).get() as any
    expect(linkedContact.company_name).toBe('Quandong Solar Pty Ltd')

    const linkedDeal = db.prepare(`
      SELECT d.deal_name, co.name as company_name
      FROM deals d JOIN companies co ON d.company_id = co.id
      WHERE d.source_id = '202'
    `).get() as any
    expect(linkedDeal.company_name).toBe('Wattlebird Engineering')

    const syncLogs = db.prepare("SELECT * FROM sync_log WHERE service = 'hubspot' ORDER BY id").all() as any[]
    expect(syncLogs).toHaveLength(3)
    expect(syncLogs[0].entity).toBe('companies')
    expect(syncLogs[0].status).toBe('success')
  }, 10000)

  it('second sync is incremental — sends GT filter on last-modified property', async () => {
    let capturedBodies: any[] = []

    const mockFetch: typeof fetch = async (_input, init) => {
      if (init?.body) capturedBodies.push(JSON.parse(init.body as string))
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    const firstBody = capturedBodies[0]
    expect(firstBody.filterGroups).toBeUndefined()

    capturedBodies = []
    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    const secondBody = capturedBodies[0]
    expect(secondBody.filterGroups).toBeDefined()
    expect(secondBody.filterGroups[0].filters[0].propertyName).toBe('lastmodifieddate')
    expect(secondBody.filterGroups[0].filters[0].operator).toBe('GT')
  })

  it('Xero data is unaffected by HubSpot sync', async () => {
    db.prepare("INSERT INTO contacts (source, source_id, name, email) VALUES ('xero', 'xc-001', 'Xero Contact', 'xero@example.com')").run()

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (init?.method === 'POST' && url.includes('objects/contacts/search')) {
        return new Response(JSON.stringify(stripPaging(contactsFixture)), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      })
    }

    await searchEntity(db, hubspotContactsConfig('test-token', mockFetch))

    const xeroContact = db.prepare("SELECT * FROM contacts WHERE source = 'xero'").get() as any
    expect(xeroContact.name).toBe('Xero Contact')

    const hubspotContacts = db.prepare("SELECT * FROM contacts WHERE source = 'hubspot'").all()
    expect(hubspotContacts).toHaveLength(3)

    const total = db.prepare('SELECT COUNT(*) as count FROM contacts').get() as any
    expect(total.count).toBe(4)
  })
})
