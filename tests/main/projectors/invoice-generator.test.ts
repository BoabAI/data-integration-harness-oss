// tests/main/projectors/invoice-generator.test.ts
import { describe, it, expect } from 'vitest'
import { generateInvoices, ANCHOR } from '../../../src/main/projectors/invoice-generator'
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

describe('generateInvoices', () => {
  it('emits one deal-linked invoice per non-none deal, Reference = deal name', () => {
    const b = biz({ deals: [
      { name: 'Deal A', stage: 'closedwon', amount: 5000, closeDate: '2026-03-01', invoice: 'paid' },
      { name: 'Deal B', stage: 'closedwon', amount: 9000, closeDate: '2026-04-01', invoice: 'none' }
    ]})
    const inv = generateInvoices(b)
    const linked = inv.filter(i => i.Reference === 'Deal A')
    expect(linked).toHaveLength(1)
    expect(inv.some(i => i.Reference === 'Deal B')).toBe(false)
    expect(linked[0].Total).toBe(5000)
  })

  it('maps invoice state to Status and AmountDue', () => {
    const paid = generateInvoices(biz({ deals: [
      { name: 'P', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'paid' }]}))
      .find(i => i.Reference === 'P')!
    expect(paid.Status).toBe('PAID'); expect(paid.AmountDue).toBe(0)

    const draft = generateInvoices(biz({ deals: [
      { name: 'D', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'draft' }]}))
      .find(i => i.Reference === 'D')!
    expect(draft.Status).toBe('DRAFT'); expect(draft.AmountDue).toBe(1000)

    const await_ = generateInvoices(biz({ deals: [
      { name: 'A', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'awaiting-payment' }]}))
      .find(i => i.Reference === 'A')!
    expect(await_.Status).toBe('AUTHORISED'); expect(await_.AmountDue).toBe(1000)
  })

  it('deal-linked invoice DueDate is 30 days after its Date', () => {
    const inv = generateInvoices(biz({ deals: [
      { name: 'X', stage: 'closedwon', amount: 1000, closeDate: '2026-03-01', invoice: 'paid' }]}))
      .find(i => i.Reference === 'X')!
    const d = new Date(inv.Date), due = new Date(inv.DueDate)
    expect(Math.round((due.getTime() - d.getTime()) / 86400000)).toBe(30)
  })

  it('is deterministic — identical output across runs', () => {
    const b = biz({ invoiceProfile: 'active-healthy' })
    expect(JSON.stringify(generateInvoices(b))).toBe(JSON.stringify(generateInvoices(b)))
  })

  it('dormant profile emits no background invoice dated within 6 months of ANCHOR', () => {
    const inv = generateInvoices(biz({ invoiceProfile: 'dormant', deals: [] }))
    const sixMonthsAgo = new Date(ANCHOR); sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6)
    expect(inv.every(i => new Date(i.Date) < sixMonthsAgo)).toBe(true)
  })

  it('prospect-none profile emits no invoices', () => {
    expect(generateInvoices(biz({ invoiceProfile: 'prospect-none', deals: [] }))).toHaveLength(0)
  })

  it('background invoices never carry a deal name as Reference', () => {
    const b = biz({ deals: [
      { name: 'Deal A', stage: 'closedwon', amount: 5000, closeDate: '2026-03-01', invoice: 'paid' }]})
    const bg = generateInvoices(b).filter(i => i.Reference !== 'Deal A')
    expect(bg.every(i => i.Reference === 'Monthly account')).toBe(true)
  })

  it('active-declining emits at least one overdue invoice (AUTHORISED, DueDate < ANCHOR)', () => {
    const inv = generateInvoices(biz({ invoiceProfile: 'active-declining', deals: [] }))
    const overdue = inv.filter(i => i.Status === 'AUTHORISED' && new Date(i.DueDate) < ANCHOR)
    expect(overdue.length).toBeGreaterThanOrEqual(1)
  })
})
