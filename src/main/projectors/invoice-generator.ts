// src/main/projectors/invoice-generator.ts
// Deterministic Xero invoice generator for a single Business.
// Produces deal-linked invoices + background invoices per invoiceProfile.

import type { Business } from './types'

// Anchor "now" — all relative dates computed from this point.
export const ANCHOR = new Date('2026-05-18T00:00:00Z')

// Invoice numbers start at 1001 so they look realistic rather than starting at 1.
const INV_SEQ_START = 1001

// Xero default Sales/revenue account code.
const XERO_REVENUE_ACCOUNT_CODE = '200'

// The guaranteed-overdue invoice in active-declining uses monthsBack=2 (March 2026).
// Invariant: DueDate = Date + 30 days must fall before ANCHOR (2026-05-18).
// With monthsBack=2 the invoice date is in March 2026; +30 days lands in April 2026,
// which is safely before the anchor.
const GUARANTEED_OVERDUE_MONTHS_BACK = 2

// ---------------------------------------------------------------------------
// Deterministic PRNG — copied from mocks/seed/generate.ts (no cross-import).
// ---------------------------------------------------------------------------

// FNV-1a 32-bit hash for deterministic seeds from string keys.
function hash32(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

// Mulberry32 PRNG — small, deterministic, good enough for fixtures.
function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

function addDays(date: Date, days: number): Date {
  const d = new Date(date)
  d.setUTCDate(d.getUTCDate() + days)
  return d
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function parseDate(str: string): Date {
  return new Date(str + 'T00:00:00Z')
}

// Return the first day of a month offset (negative = past) from ANCHOR.
function monthStart(monthsBack: number): Date {
  const d = new Date(ANCHOR)
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - monthsBack)
  return d
}

// ---------------------------------------------------------------------------
// Xero types
// ---------------------------------------------------------------------------

export interface XeroLineItem {
  Description: string
  Quantity: number
  UnitAmount: number
  LineAmount: number
  AccountCode: string
}

export interface XeroInvoice {
  InvoiceID: string
  InvoiceNumber: string
  Type: 'ACCREC'
  Status: 'DRAFT' | 'AUTHORISED' | 'PAID'
  Contact: { ContactID: string; Name: string }
  Date: string        // YYYY-MM-DD
  DueDate: string     // YYYY-MM-DD
  Total: number
  AmountDue: number
  Reference: string
  CurrencyCode: 'AUD'
  LineItems: XeroLineItem[]
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function singleLineItem(total: number, description: string): XeroLineItem[] {
  return [{
    Description: description,
    Quantity: 1,
    UnitAmount: total,
    LineAmount: total,
    AccountCode: XERO_REVENUE_ACCOUNT_CODE
  }]
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export function generateInvoices(business: Business): XeroInvoice[] {
  // rng drives background-invoice variation only; deal-linked invoices are fully determined by the deal.
  const rng = makeRng(hash32(business.key))
  const invoices: XeroInvoice[] = []
  let invSeq = INV_SEQ_START
  const contactID = 'xero-' + business.key
  const contactName = business.name

  // --- 1. Deal-linked invoices ---
  business.deals.forEach((deal, index) => {
    if (deal.invoice === 'none') return

    const dateRaw = addDays(parseDate(deal.closeDate), 3)
    const date = formatDate(dateRaw)
    const dueDate = formatDate(addDays(dateRaw, 30))

    let status: 'DRAFT' | 'AUTHORISED' | 'PAID'
    let amountDue: number
    if (deal.invoice === 'paid') {
      status = 'PAID'; amountDue = 0
    } else if (deal.invoice === 'draft') {
      status = 'DRAFT'; amountDue = deal.amount
    } else {
      // awaiting-payment
      status = 'AUTHORISED'; amountDue = deal.amount
    }

    invoices.push({
      InvoiceID: `xinv-${business.key}-deal-${index}`,
      InvoiceNumber: `INV-${invSeq++}`,
      Type: 'ACCREC',
      Status: status,
      Contact: { ContactID: contactID, Name: contactName },
      Date: date,
      DueDate: dueDate,
      Total: deal.amount,
      AmountDue: amountDue,
      Reference: deal.name,
      CurrencyCode: 'AUD',
      LineItems: singleLineItem(deal.amount, 'Project work')
    })
  })

  // --- 2. Background invoices by invoiceProfile ---
  if (business.invoiceProfile === 'prospect-none') {
    return invoices
  }

  const monthly = round2(business.annualRevenue / 12)

  const buildBgInvoice = (
    index: number,
    monthsBack: number,
    status: 'PAID' | 'AUTHORISED'
  ): XeroInvoice => {
    const dateRaw = monthStart(monthsBack)
    // Deterministic day within 1-28 for that month.
    const day = 1 + Math.floor(rng() * 28)
    dateRaw.setUTCDate(day)
    const total = round2(monthly * (0.5 + rng() * 0.5))
    const amountDue = status === 'PAID' ? 0 : total
    return {
      InvoiceID: `xinv-${business.key}-bg-${index}`,
      InvoiceNumber: `INV-${invSeq++}`,
      Type: 'ACCREC',
      Status: status,
      Contact: { ContactID: contactID, Name: contactName },
      Date: formatDate(dateRaw),
      DueDate: formatDate(addDays(dateRaw, 30)),
      Total: total,
      AmountDue: amountDue,
      Reference: 'Monthly account',
      CurrencyCode: 'AUD',
      LineItems: singleLineItem(total, 'Monthly account')
    }
  }

  let bgIndex = 0

  if (business.invoiceProfile === 'active-healthy') {
    // One invoice per month for months 1..12 before ANCHOR.
    // ~90% PAID, rest AUTHORISED.
    for (let m = 1; m <= 12; m++) {
      const status = rng() < 0.9 ? 'PAID' : 'AUTHORISED'
      invoices.push(buildBgInvoice(bgIndex++, m, status))
    }

  } else if (business.invoiceProfile === 'active-declining') {
    // Months 12..7 before ANCHOR — one per month.
    for (let m = 12; m >= 7; m--) {
      const status = rng() < 0.7 ? 'PAID' : 'AUTHORISED'
      invoices.push(buildBgInvoice(bgIndex++, m, status))
    }
    // Special case: guaranteed-overdue AUTHORISED invoice.
    // monthsBack=GUARANTEED_OVERDUE_MONTHS_BACK ensures DueDate < ANCHOR (see constant above).
    invoices.push(buildBgInvoice(bgIndex++, GUARANTEED_OVERDUE_MONTHS_BACK, 'AUTHORISED'))
    // Thin months: 6, 3, 1 before ANCHOR — probabilistic PAID/AUTHORISED status.
    const thinMonths = [6, 3, 1]
    for (const m of thinMonths) {
      const status = rng() < 0.5 ? 'PAID' : 'AUTHORISED'
      invoices.push(buildBgInvoice(bgIndex++, m, status))
    }

  } else if (business.invoiceProfile === 'dormant') {
    // Invoices ONLY for months 12..7 before ANCHOR. Nothing within 6 months.
    for (let m = 12; m >= 7; m--) {
      const status = rng() < 0.85 ? 'PAID' : 'AUTHORISED'
      invoices.push(buildBgInvoice(bgIndex++, m, status))
    }
  }

  return invoices
}
