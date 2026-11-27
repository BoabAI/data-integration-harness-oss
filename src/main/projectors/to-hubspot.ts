// src/main/projectors/to-hubspot.ts
// Projects one canonical Business into HubSpot company/contacts/deals records.
// Property key names match the HubSpot company/contact/deal property API
// (consumed by scripts/seed-hubspot-lib.ts).

import type { Business } from './types'

export interface HubSpotCompany {
  companyKey: string
  properties: Record<string, string>
}

export interface HubSpotContact {
  companyKey: string
  properties: Record<string, string>
}

export interface HubSpotDeal {
  companyKey: string
  properties: Record<string, string>
}

export interface HubSpotProjection {
  company: HubSpotCompany
  contacts: HubSpotContact[]
  deals: HubSpotDeal[]
}

export function toHubSpot(business: Business): HubSpotProjection {
  const company: HubSpotCompany = {
    companyKey: business.key,
    properties: {
      name: business.name,
      domain: business.domain,
      industry: business.industry,
      city: business.city,
      state: business.state,
      country: 'Australia',
      numberofemployees: String(business.employees),
      annualrevenue: String(business.annualRevenue),
      lifecyclestage: business.lifecycleStage,
      createdate: business.createdDate + 'T00:00:00Z'
    }
  }

  const contacts: HubSpotContact[] = business.contacts.map(c => ({
    companyKey: business.key,
    properties: {
      firstname: c.firstName,
      lastname: c.lastName,
      email: c.email,
      phone: business.phone,
      jobtitle: c.jobTitle,
      lifecyclestage: business.lifecycleStage
    }
  }))

  const deals: HubSpotDeal[] = business.deals.map(d => ({
    companyKey: business.key,
    properties: {
      dealname: d.name,
      dealstage: d.stage,
      amount: String(d.amount),
      closedate: d.closeDate + 'T00:00:00Z',
      pipeline: 'default'
    }
  }))

  return { company, contacts, deals }
}
