// HubSpot seed library: client + orchestrator.
// Tested by tests/scripts/seed-hubspot-lib.test.ts.

const HUBSPOT_BASE = 'https://api.hubapi.com'
const ASSOC_TYPE_CONTACT_COMPANY = 279
const ASSOC_TYPE_DEAL_COMPANY = 341

// HubSpot sets createdate automatically; user-supplied values are silently
// discarded (or cause unexpected behaviour on some portal configurations).
// Strip it from company properties before POSTing to keep the payload clean.
const SERVER_MANAGED_COMPANY_FIELDS = ['createdate'] as const

export type HubspotClient = {
  createCompany(properties: Record<string, unknown>): Promise<string | 'SKIPPED'>
  createContact(properties: Record<string, unknown>, companyId: string): Promise<string | 'SKIPPED'>
  createDeal(properties: Record<string, unknown>, companyId: string): Promise<string | 'SKIPPED'>
}

export function createHubspotClient(
  token: string,
  fetchFn: typeof fetch = fetch
): HubspotClient {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }

  async function post(path: string, body: unknown, retries = 0): Promise<string | 'SKIPPED'> {
    const res = await fetchFn(`${HUBSPOT_BASE}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    })

    if (res.status === 429) {
      // Rate limited. Retry ONCE with a bounded Retry-After wait.
      if (retries >= 1) {
        throw new Error(`HubSpot 429 at ${path} after retry exhausted`)
      }
      // Guard against non-numeric Retry-After (parseInt('abc', 10) === NaN, which
      // would make setTimeout fire immediately and tight-loop the rate limiter).
      // Also cap at 60s so a hostile/broken header can't stall the seed for hours.
      const raw = parseInt(res.headers.get('Retry-After') ?? '10', 10)
      const wait = Number.isFinite(raw) ? Math.min(raw, 60) : 10
      await new Promise(r => setTimeout(r, wait * 1000))
      return post(path, body, retries + 1)
    }

    if (res.status === 409) {
      return 'SKIPPED'
    }

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`HubSpot ${res.status} at ${path}: ${text}`)
    }

    const data = (await res.json()) as { id: string }
    return data.id
  }

  return {
    createCompany(properties) {
      return post('/crm/v3/objects/companies', { properties })
    },
    createContact(properties, companyId) {
      return post('/crm/v3/objects/contacts', {
        properties,
        associations: [{
          to: { id: companyId },
          types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: ASSOC_TYPE_CONTACT_COMPANY }]
        }]
      })
    },
    createDeal(properties, companyId) {
      return post('/crm/v3/objects/deals', {
        properties,
        associations: [{
          to: { id: companyId },
          types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: ASSOC_TYPE_DEAL_COMPANY }]
        }]
      })
    }
  }
}

export type CompanyFixture = {
  companyKey: string
  xeroMatch: boolean
  properties: Record<string, unknown>
}

export type ContactFixture = {
  companyKey: string
  properties: Record<string, unknown>
}

export type DealFixture = {
  companyKey: string
  properties: Record<string, unknown>
}

export type SeedFixtures = {
  companies: CompanyFixture[]
  contacts: ContactFixture[]
  deals: DealFixture[]
}

export type SeedSummary = {
  companiesCreated: number
  companiesSkipped: number
  contactsCreated: number
  contactsSkipped: number
  dealsCreated: number
  dealsSkipped: number
  xeroMatchDomains: string[]
}

// Strip server-managed fields from company properties before POSTing.
// HubSpot sets createdate automatically — user-supplied values are silently
// discarded, so we strip them here to keep POSTs clean and to make it
// explicit that these fields are not ours to control.
function stripServerFields(properties: Record<string, unknown>): Record<string, unknown> {
  const result = { ...properties }
  for (const field of SERVER_MANAGED_COMPANY_FIELDS) {
    delete result[field]
  }
  return result
}

export async function seedAll(
  client: HubspotClient,
  fixtures: SeedFixtures
): Promise<SeedSummary> {
  const summary: SeedSummary = {
    companiesCreated: 0,
    companiesSkipped: 0,
    contactsCreated: 0,
    contactsSkipped: 0,
    dealsCreated: 0,
    dealsSkipped: 0,
    xeroMatchDomains: []
  }

  // Validate all contact/deal companyKeys resolve to a company fixture before
  // we start POSTing (otherwise we'd create orphan companies before failing).
  const validKeys = new Set(fixtures.companies.map(c => c.companyKey))
  for (const c of fixtures.contacts) {
    if (!validKeys.has(c.companyKey)) {
      throw new Error(`Unknown companyKey in contacts: ${c.companyKey}`)
    }
  }
  for (const d of fixtures.deals) {
    if (!validKeys.has(d.companyKey)) {
      throw new Error(`Unknown companyKey in deals: ${d.companyKey}`)
    }
  }

  // Companies first. Build key → id map.
  const companyIds = new Map<string, string>()
  for (const co of fixtures.companies) {
    // Strip server-managed fields (e.g. createdate) before POST.
    // companyKey and xeroMatch are fixture envelope fields, not inside properties,
    // so they never reach the POST body regardless.
    const properties = stripServerFields(co.properties)
    const result = await client.createCompany(properties)
    if (result === 'SKIPPED') {
      summary.companiesSkipped++
    } else {
      companyIds.set(co.companyKey, result)
      summary.companiesCreated++
      if (co.xeroMatch && typeof co.properties.domain === 'string') {
        summary.xeroMatchDomains.push(co.properties.domain)
      }
    }
  }

  // Contacts second.
  for (const ct of fixtures.contacts) {
    const companyId = companyIds.get(ct.companyKey)
    if (!companyId) {
      // Company was skipped — can't associate. Count as skipped.
      summary.contactsSkipped++
      continue
    }
    const result = await client.createContact(ct.properties, companyId)
    if (result === 'SKIPPED') summary.contactsSkipped++
    else summary.contactsCreated++
  }

  // Deals third.
  for (const dl of fixtures.deals) {
    const companyId = companyIds.get(dl.companyKey)
    if (!companyId) {
      summary.dealsSkipped++
      continue
    }
    const result = await client.createDeal(dl.properties, companyId)
    if (result === 'SKIPPED') summary.dealsSkipped++
    else summary.dealsCreated++
  }

  return summary
}
