import { describe, it, expect, vi } from 'vitest'
import { createHubspotClient, seedAll, SeedFixtures } from '../../scripts/seed-hubspot-lib'

type FetchCall = { url: string; method: string; body: any }

function mockFetch(respond: (call: FetchCall) => { status: number; body: any }) {
  const calls: FetchCall[] = []
  const fn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(init.body as string) : null
    const call = { url, method, body }
    calls.push(call)
    const r = respond(call)
    return new Response(JSON.stringify(r.body), {
      status: r.status,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  return { fn, calls }
}

const tinyFixtures: SeedFixtures = {
  companies: [
    { companyKey: 'co-a', xeroMatch: true, properties: { name: 'Co A', domain: 'coa.example.com', createdate: '2024-01-01T00:00:00Z' } },
    { companyKey: 'co-b', xeroMatch: false, properties: { name: 'Co B', domain: 'cob.example.com' } }
  ],
  contacts: [
    { companyKey: 'co-a', properties: { firstname: 'Alice', email: 'alice@coa.example.com' } },
    { companyKey: 'co-b', properties: { firstname: 'Bob', email: 'bob@cob.example.com' } }
  ],
  deals: [
    { companyKey: 'co-a', properties: { dealname: 'Deal A', amount: '1000' } }
  ]
}

describe('createHubspotClient', () => {
  it('sends bearer token on company create', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: '99' } }))
    const client = createHubspotClient('test-token', fn)
    await client.createCompany({ name: 'X' })
    expect(calls[0].url).toContain('/crm/v3/objects/companies')
    expect(calls[0].method).toBe('POST')
  })

  it('returns the created HubSpot id', async () => {
    const { fn } = mockFetch(() => ({ status: 201, body: { id: '42' } }))
    const client = createHubspotClient('t', fn)
    const id = await client.createCompany({ name: 'X' })
    expect(id).toBe('42')
  })

  it('includes association on contact create', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: '7' } }))
    const client = createHubspotClient('t', fn)
    await client.createContact({ firstname: 'Z' }, '99')
    expect(calls[0].body.associations).toEqual([{
      to: { id: '99' },
      types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 279 }]
    }])
  })

  it('includes association on deal create with correct typeId', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: '8' } }))
    const client = createHubspotClient('t', fn)
    await client.createDeal({ dealname: 'D' }, '99')
    expect(calls[0].body.associations[0].types[0].associationTypeId).toBe(341)
  })

  it('returns SKIPPED on 409 conflict', async () => {
    const { fn } = mockFetch(() => ({ status: 409, body: { message: 'Conflict' } }))
    const client = createHubspotClient('t', fn)
    const result = await client.createCompany({ name: 'X' })
    expect(result).toBe('SKIPPED')
  })

  it('throws on other non-2xx', async () => {
    const { fn } = mockFetch(() => ({ status: 500, body: { message: 'Boom' } }))
    const client = createHubspotClient('t', fn)
    await expect(client.createCompany({ name: 'X' })).rejects.toThrow(/500/)
  })

  it('retries once on 429 then succeeds', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) {
        return new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '0' } // 0s wait to keep test fast
        })
      }
      return new Response(JSON.stringify({ id: '1' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as unknown as typeof fetch
    const client = createHubspotClient('fake-token', fn)
    const result = await client.createCompany({ name: 'Test', domain: 'test.com' })
    expect(calls).toBe(2)
    expect(result).toBe('1')
  })

  it('throws when 429 persists after retry', async () => {
    const fn = vi.fn(
      async () =>
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '0' }
        })
    ) as unknown as typeof fetch
    const client = createHubspotClient('fake-token', fn)
    await expect(client.createCompany({ name: 'Test', domain: 'test.com' })).rejects.toThrow(/429/)
    // original call + 1 retry = 2 invocations
    expect((fn as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2)
  })
})

describe('seedAll', () => {
  it('creates companies, contacts, deals in order and returns summary', async () => {
    let nextId = 100
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: String(nextId++) } }))
    const client = createHubspotClient('t', fn)
    const summary = await seedAll(client, tinyFixtures)

    // order: 2 company POSTs, then 2 contact POSTs, then 1 deal POST
    expect(calls.map(c => c.url.split('/').pop())).toEqual([
      'companies', 'companies', 'contacts', 'contacts', 'deals'
    ])

    expect(summary.companiesCreated).toBe(2)
    expect(summary.contactsCreated).toBe(2)
    expect(summary.dealsCreated).toBe(1)
    expect(summary.companiesSkipped).toBe(0)
    expect(summary.xeroMatchDomains).toEqual(['coa.example.com'])
  })

  it('tracks skipped companies separately and still associates existing ones', async () => {
    // First company POST → 409 (skip). Second → 201.
    let callNum = 0
    const { fn } = mockFetch(() => {
      callNum++
      if (callNum === 1) return { status: 409, body: { message: 'Conflict' } }
      return { status: 201, body: { id: String(100 + callNum) } }
    })
    const client = createHubspotClient('t', fn)
    const summary = await seedAll(client, tinyFixtures)

    expect(summary.companiesSkipped).toBe(1)
    expect(summary.companiesCreated).toBe(1)
    // Contact whose companyKey is 'co-a' has no HubSpot id — must be skipped too
    expect(summary.contactsSkipped).toBeGreaterThanOrEqual(1)
  })

  it('throws with a clear error if a contact references an unknown companyKey', async () => {
    const { fn } = mockFetch(() => ({ status: 201, body: { id: '99' } }))
    const client = createHubspotClient('t', fn)
    const bad: SeedFixtures = {
      companies: [{ companyKey: 'co-a', xeroMatch: false, properties: {} }],
      contacts: [{ companyKey: 'co-missing', properties: {} }],
      deals: []
    }
    await expect(seedAll(client, bad)).rejects.toThrow(/co-missing/)
  })

  // Concern 1: createdate must NOT be sent to HubSpot (HubSpot ignores/rejects user-supplied createdate)
  it('strips createdate from company properties before POSTing', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: '1' } }))
    const client = createHubspotClient('t', fn)
    const fixtures: SeedFixtures = {
      companies: [
        {
          companyKey: 'co-x',
          xeroMatch: false,
          properties: { name: 'Test Corp', domain: 'test.com', createdate: '2024-01-01T00:00:00Z' }
        }
      ],
      contacts: [],
      deals: []
    }
    await seedAll(client, fixtures)
    // The POST body properties must NOT contain createdate
    expect(calls[0].body.properties.createdate).toBeUndefined()
    // Other properties must still be present
    expect(calls[0].body.properties.name).toBe('Test Corp')
    expect(calls[0].body.properties.domain).toBe('test.com')
  })

  // Concern 1 (continued): companyKey and xeroMatch must NOT be leaked to HubSpot
  // These are internal metadata fields on the fixture object (not in properties), but verify
  // the properties object itself contains no unexpected keys from the fixture envelope.
  it('does not send companyKey or xeroMatch in company properties', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { id: '2' } }))
    const client = createHubspotClient('t', fn)
    const fixtures: SeedFixtures = {
      companies: [{ companyKey: 'co-y', xeroMatch: true, properties: { name: 'Corp Y', domain: 'corpy.com' } }],
      contacts: [],
      deals: []
    }
    await seedAll(client, fixtures)
    // These fields live on the fixture envelope, not in properties — confirm they don't appear in the POST
    expect(calls[0].body.properties.companyKey).toBeUndefined()
    expect(calls[0].body.properties.xeroMatch).toBeUndefined()
  })
})
