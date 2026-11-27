// src/main/projectors/types.ts
// Canonical dummy-data model. One Business projects into HubSpot + Xero records.
// See docs/specs/2026-05-18-canonical-dataset-redesign-design.md

/** Controls the matching Xero invoice for a closedwon deal. */
export type DealInvoiceState = 'none' | 'draft' | 'awaiting-payment' | 'paid'

/** Shapes a business's background (non-deal) Xero invoice history. */
export type InvoiceProfile =
  | 'active-healthy'
  | 'active-declining'
  | 'dormant'
  | 'prospect-none'

export type DealStage =
  | 'appointmentscheduled'
  | 'qualifiedtobuy'
  | 'presentationscheduled'
  | 'decisionmakerboughtin'
  | 'contractsent'
  | 'closedwon'
  | 'closedlost'

export interface CanonicalContact {
  firstName: string
  lastName: string
  email: string
  jobTitle: string
  primary: boolean
}

export interface CanonicalDeal {
  name: string
  stage: DealStage
  amount: number
  /** ISO date (YYYY-MM-DD). Past for closed deals, future for open deals. */
  closeDate: string
  /** Invoice state. Always 'none' for non-closedwon deals. */
  invoice: DealInvoiceState
}

export interface Business {
  /** Internal id; never sent to any system. kebab-case. */
  key: string
  /** THE join key — identical in the HubSpot company and Xero contact. */
  name: string
  domain: string
  /** A HubSpot standard industry enum value. */
  industry: string
  city: string
  /** One of: NSW VIC QLD WA SA TAS ACT NT */
  state: string
  /** 4-digit AU postcode. */
  postcode: string
  phone: string
  employees: number
  annualRevenue: number
  /** ISO date the business became known (HubSpot createdate). */
  createdDate: string
  /** When true, toXero projects a Xero contact + invoices. */
  inXero: boolean
  lifecycleStage: string
  contacts: CanonicalContact[]
  deals: CanonicalDeal[]
  invoiceProfile: InvoiceProfile
}
