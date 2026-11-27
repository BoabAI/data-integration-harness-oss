// src/main/projectors/to-xero.ts
// Projects a canonical Business into Xero records (contact + invoices).
import type { Business } from './types'
import { generateInvoices, type XeroInvoice } from './invoice-generator'

export interface XeroContact {
  ContactID: string
  Name: string
  EmailAddress: string
  Phones: { PhoneType: string; PhoneNumber: string }[]
  ContactStatus: 'ACTIVE'
  FirstName: string
  LastName: string
}

export interface XeroProjection {
  contact: XeroContact | null
  invoices: XeroInvoice[]
}

export function toXero(business: Business): XeroProjection {
  if (!business.inXero) return { contact: null, invoices: [] }

  const primary = business.contacts.find(c => c.primary) ?? business.contacts[0]
  const contact: XeroContact = {
    ContactID: `xero-${business.key}`,
    Name: business.name,
    EmailAddress: primary?.email ?? `accounts@${business.domain}`,
    Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: business.phone }],
    ContactStatus: 'ACTIVE',
    FirstName: primary?.firstName ?? business.name.split(' ')[0],
    LastName: primary?.lastName ?? business.name.split(' ').slice(1).join(' ')
  }
  return { contact, invoices: generateInvoices(business) }
}
