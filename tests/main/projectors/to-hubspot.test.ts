// tests/main/projectors/to-hubspot.test.ts
import { describe, it, expect } from 'vitest'
import { toHubSpot } from '../../../src/main/projectors/to-hubspot'
import type { Business } from '../../../src/main/projectors/types'

function biz(overrides: Partial<Business>): Business {
  return {
    key: 'test-co', name: 'Test Co', domain: 'test.example.com', industry: 'RETAIL',
    city: 'Sydney', state: 'NSW', postcode: '2000', phone: '+61 2 9000 0000',
    employees: 10, annualRevenue: 1000000, createdDate: '2024-01-01',
    inXero: true, lifecycleStage: 'customer',
    contacts: [{ firstName: 'A', lastName: 'B', email: 'a@test.example.com', jobTitle: 'Owner', primary: true }],
    deals: [{ name: 'D', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'paid' }],
    invoiceProfile: 'active-healthy', ...overrides
  }
}

describe('toHubSpot', () => {
  it('projects one company with name identical to the business name', () => {
    const { company } = toHubSpot(biz({ name: 'Norwood Auto Detailing' }))
    expect(company.properties.name).toBe('Norwood Auto Detailing')
    expect(company.companyKey).toBe('test-co')
  })

  it('projects every contact and deal, cross-referenced by companyKey', () => {
    const r = toHubSpot(biz({}))
    expect(r.contacts).toHaveLength(1)
    expect(r.deals).toHaveLength(1)
    expect(r.contacts[0].companyKey).toBe('test-co')
    expect(r.deals[0].companyKey).toBe('test-co')
  })

  it('maps deal fields to HubSpot deal properties', () => {
    const { deals } = toHubSpot(biz({ deals: [
      { name: 'Big Deal', stage: 'closedwon', amount: 4800, closeDate: '2026-03-01', invoice: 'paid' }]}))
    expect(deals[0].properties.dealname).toBe('Big Deal')
    expect(deals[0].properties.dealstage).toBe('closedwon')
    expect(deals[0].properties.amount).toBe('4800')
  })

  it('company properties carry city, state, industry, annualrevenue', () => {
    const { company } = toHubSpot(biz({ city: 'Perth', state: 'WA', industry: 'FARMING' }))
    expect(company.properties.city).toBe('Perth')
    expect(company.properties.state).toBe('WA')
    expect(company.properties.industry).toBe('FARMING')
    expect(company.properties.annualrevenue).toBe('1000000')
  })
})
