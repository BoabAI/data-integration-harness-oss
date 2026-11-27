import type { SearchEntityConfig } from './search-sync'
import type Database from 'better-sqlite3'

// Property name quirk: contacts use `lastmodifieddate`; companies and deals
// use `hs_lastmodifieddate`. This is HubSpot's, not ours — don't try to unify.

export function hubspotCompaniesConfig(
  accessToken: string,
  fetchFn?: typeof fetch
): SearchEntityConfig {
  return {
    service: 'hubspot',
    entity: 'companies',
    searchUrl: 'https://api.hubapi.com/crm/v3/objects/companies/search',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    pageSize: 200,
    responseKey: 'results',
    lastModifiedProperty: 'hs_lastmodifieddate',
    properties: ['name', 'domain', 'industry', 'hs_object_id', 'hs_lastmodifieddate'],
    table: 'companies',
    fieldMapper: (raw: any) => ({
      sourceId: raw.id,
      data: {
        name: raw.properties?.name ?? 'Unknown',
        domain: raw.properties?.domain ?? null,
        industry: raw.properties?.industry ?? null,
        extra_data: JSON.stringify(raw.properties)
      }
    }),
    fetchFn
  }
}

export function hubspotContactsConfig(
  accessToken: string,
  fetchFn?: typeof fetch
): SearchEntityConfig {
  return {
    service: 'hubspot',
    entity: 'contacts',
    searchUrl: 'https://api.hubapi.com/crm/v3/objects/contacts/search',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    pageSize: 200,
    responseKey: 'results',
    lastModifiedProperty: 'lastmodifieddate',
    properties: ['firstname', 'lastname', 'email', 'phone', 'company', 'hs_object_id', 'lastmodifieddate'],
    table: 'contacts',
    fieldMapper: (raw: any) => {
      const first = raw.properties?.firstname ?? ''
      const last = raw.properties?.lastname ?? ''
      const name = `${first} ${last}`.trim() || 'Unknown'
      return {
        sourceId: raw.id,
        data: {
          name,
          email: raw.properties?.email ?? null,
          phone: raw.properties?.phone ?? null,
          extra_data: JSON.stringify(raw.properties)
        }
      }
    },
    fetchFn
  }
}

export function hubspotDealsConfig(
  accessToken: string,
  fetchFn?: typeof fetch
): SearchEntityConfig {
  return {
    service: 'hubspot',
    entity: 'deals',
    searchUrl: 'https://api.hubapi.com/crm/v3/objects/deals/search',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    pageSize: 200,
    responseKey: 'results',
    lastModifiedProperty: 'hs_lastmodifieddate',
    properties: ['dealname', 'dealstage', 'amount', 'closedate', 'pipeline', 'hs_object_id', 'hs_lastmodifieddate'],
    table: 'deals',
    fieldMapper: (raw: any) => {
      const amount = raw.properties?.amount != null ? parseFloat(raw.properties.amount) : null
      const closedate = raw.properties?.closedate
        ? raw.properties.closedate.slice(0, 10)
        : null
      return {
        sourceId: raw.id,
        data: {
          deal_name: raw.properties?.dealname ?? null,
          deal_stage: raw.properties?.dealstage ?? null,
          amount: Number.isNaN(amount) ? null : amount,
          close_date: closedate,
          extra_data: JSON.stringify(raw.properties)
        }
      }
    },
    fetchFn
  }
}

export async function syncHubSpotAssociations(
  db: Database.Database,
  accessToken: string,
  fetchFn?: typeof fetch
): Promise<void> {
  const doFetch = fetchFn ?? fetch
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json'
  }

  const hubspotContacts = db.prepare("SELECT id, source_id FROM contacts WHERE source = 'hubspot'").all() as { id: number; source_id: string }[]
  const hubspotDeals = db.prepare("SELECT id, source_id FROM deals WHERE source = 'hubspot'").all() as { id: number; source_id: string }[]

  const companyLookup = new Map<string, number>()
  const companies = db.prepare("SELECT id, source_id FROM companies WHERE source = 'hubspot'").all() as { id: number; source_id: string }[]
  for (const co of companies) {
    companyLookup.set(co.source_id, co.id)
  }

  if (companies.length === 0) return

  if (hubspotContacts.length > 0) {
    const contactIds = hubspotContacts.map(c => c.source_id)
    const contactAssocResponse = await doFetch(
      'https://api.hubapi.com/crm/v4/associations/contacts/companies/batch/read',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ inputs: contactIds.map(id => ({ id })) })
      }
    )

    if (contactAssocResponse.ok) {
      const assocData = await contactAssocResponse.json() as any
      const updateContact = db.prepare("UPDATE contacts SET company_id = ? WHERE source = 'hubspot' AND source_id = ?")
      for (const result of assocData.results ?? []) {
        const contactSourceId = result.from?.id
        const companySourceId = result.to?.[0]?.id
        if (contactSourceId && companySourceId) {
          const localCompanyId = companyLookup.get(companySourceId)
          if (localCompanyId) {
            updateContact.run(localCompanyId, contactSourceId)
          }
        }
      }
    }
  }

  if (hubspotDeals.length > 0) {
    const dealIds = hubspotDeals.map(d => d.source_id)
    const dealAssocResponse = await doFetch(
      'https://api.hubapi.com/crm/v4/associations/deals/companies/batch/read',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ inputs: dealIds.map(id => ({ id })) })
      }
    )

    if (dealAssocResponse.ok) {
      const assocData = await dealAssocResponse.json() as any
      const updateDeal = db.prepare("UPDATE deals SET company_id = ? WHERE source = 'hubspot' AND source_id = ?")
      for (const result of assocData.results ?? []) {
        const dealSourceId = result.from?.id
        const companySourceId = result.to?.[0]?.id
        if (dealSourceId && companySourceId) {
          const localCompanyId = companyLookup.get(companySourceId)
          if (localCompanyId) {
            updateDeal.run(localCompanyId, dealSourceId)
          }
        }
      }
    }
  }
}
