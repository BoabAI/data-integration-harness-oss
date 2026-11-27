// tests/main/projectors/to-xero.test.ts
import { describe, it, expect } from 'vitest'
import { toXero } from '../../../src/main/projectors/to-xero'
import type { Business } from '../../../src/main/projectors/types'

function biz(overrides: Partial<Business>): Business {
  return {
    key: 'test-co', name: 'Test Co', domain: 'test.example.com', industry: 'RETAIL',
    city: 'Sydney', state: 'NSW', postcode: '2000', phone: '+61 2 9000 0000',
    employees: 10, annualRevenue: 1000000, createdDate: '2024-01-01',
    inXero: true, lifecycleStage: 'customer', contacts: [], deals: [],
    invoiceProfile: 'active-healthy', ...overrides
  }
}

describe('toXero', () => {
  it('returns null contact when inXero is false', () => {
    expect(toXero(biz({ inXero: false, invoiceProfile: 'prospect-none' })).contact).toBeNull()
  })

  it('projects a Xero contact with name identical to the business name', () => {
    const { contact } = toXero(biz({ name: 'Norwood Auto Detailing' }))
    expect(contact!.Name).toBe('Norwood Auto Detailing')
    expect(contact!.ContactID).toBe('xero-test-co')
  })

  it('uses the primary contact email for EmailAddress', () => {
    const { contact } = toXero(biz({ contacts: [
      { firstName: 'A', lastName: 'B', email: 'sec@test.example.com', jobTitle: 'X', primary: false },
      { firstName: 'C', lastName: 'D', email: 'main@test.example.com', jobTitle: 'Y', primary: true }
    ]}))
    expect(contact!.EmailAddress).toBe('main@test.example.com')
  })

  it('all generated invoices reference this business contact', () => {
    const { contact, invoices } = toXero(biz({ deals: [
      { name: 'D', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'paid' }]}))
    expect(invoices.every(i => i.Contact.ContactID === contact!.ContactID)).toBe(true)
  })

  it('emits no contact and no invoices for a prospect', () => {
    const r = toXero(biz({ inXero: false, invoiceProfile: 'prospect-none' }))
    expect(r.contact).toBeNull()
    expect(r.invoices).toHaveLength(0)
  })
})
