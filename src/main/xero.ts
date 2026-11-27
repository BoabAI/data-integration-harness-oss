import type { SyncEntityConfig } from './sync'
import { XERO_API_BASE, XERO_IDENTITY_BASE } from './api-bases'

export function parseXeroDate(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null
  const epochMatch = dateStr.match(/\/Date\((\d+)([+-]\d+)?\)\//)
  if (epochMatch) {
    return new Date(parseInt(epochMatch[1], 10)).toISOString().slice(0, 10)
  }
  if (dateStr.match(/^\d{4}-\d{2}-\d{2}/)) {
    return dateStr.slice(0, 10)
  }
  return null
}

function extractDefaultPhone(phones: any[] | undefined): string | null {
  if (!Array.isArray(phones)) return null
  const defaultPhone = phones.find((p: any) => p.PhoneType === 'DEFAULT')
  return defaultPhone?.PhoneNumber || null
}

export function xeroContactsConfig(
  accessToken: string,
  tenantId: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'xero',
    entity: 'contacts',
    // includeArchived=true is critical: Xero's Contacts endpoint, when called
    // with a `page` query param, defaults to ContactStatus=ACTIVE only. Invoices
    // regularly reference ARCHIVED contacts (old customers, closed suppliers),
    // so omitting this produces orphaned invoice.contact_source_id FKs and the
    // "contact name is missing" class of bugs in every downstream view.
    baseUrl: `${XERO_API_BASE}/api.xro/2.0/Contacts?includeArchived=true`,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'xero-tenant-id': tenantId,
      Accept: 'application/json'
    },
    pagination: { type: 'page-number', pageSize: 100 },
    responseKey: 'Contacts',
    table: 'contacts',
    incrementalSync: {
      type: 'header',
      paramName: 'If-Modified-Since',
      formatTimestamp: (ts) => new Date(ts).toUTCString()
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.ContactID,
      data: {
        name: raw.Name ?? null,
        email: raw.EmailAddress ?? null,
        phone: extractDefaultPhone(raw.Phones),
        extra_data: JSON.stringify({
          ContactStatus: raw.ContactStatus,
          FirstName: raw.FirstName,
          LastName: raw.LastName,
          AccountNumber: raw.AccountNumber
        })
      }
    }),
    fetchFn
  }
}

export function xeroInvoicesConfig(
  accessToken: string,
  tenantId: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'xero',
    entity: 'invoices',
    baseUrl: `${XERO_API_BASE}/api.xro/2.0/Invoices`,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'xero-tenant-id': tenantId,
      Accept: 'application/json'
    },
    pagination: { type: 'page-number', pageSize: 100 },
    responseKey: 'Invoices',
    table: 'invoices',
    incrementalSync: {
      type: 'header',
      paramName: 'If-Modified-Since',
      formatTimestamp: (ts) => new Date(ts).toUTCString()
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.InvoiceID,
      data: {
        contact_source_id: raw.Contact?.ContactID ?? null,
        invoice_number: raw.InvoiceNumber ?? null,
        type: raw.Type ?? null,
        status: raw.Status ?? null,
        date: parseXeroDate(raw.Date),
        due_date: parseXeroDate(raw.DueDate),
        total: raw.Total ?? null,
        amount_due: raw.AmountDue ?? null,
        extra_data: JSON.stringify({
          Reference: raw.Reference,
          CurrencyCode: raw.CurrencyCode,
          // Contact name/ID fallback: if the contacts sync ever misses a row
          // (archived, permissions, partial sync), downstream views can still
          // render a name by falling back to this copy instead of showing blank.
          ContactID: raw.Contact?.ContactID ?? null,
          ContactName: raw.Contact?.Name ?? null
        })
      }
    }),
    childMapper: (raw: any, parentId: number) => ({
      table: 'invoice_line_items',
      rows: (raw.LineItems ?? []).map((li: any) => ({
        invoice_id: parentId,
        description: li.Description ?? null,
        quantity: li.Quantity ?? null,
        unit_price: li.UnitAmount ?? null,
        line_amount: li.LineAmount ?? null,
        account_code: li.AccountCode ?? null,
        extra_data: null
      }))
    }),
    fetchFn
  }
}

export async function refreshAccessToken(
  clientId: string,
  refreshToken: string,
  onTokenUpdate: (accessToken: string, refreshToken: string) => void,
  fetchFn?: typeof fetch
): Promise<string> {
  const doFetch = fetchFn ?? fetch
  const response = await doFetch(`${XERO_IDENTITY_BASE}/connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken
    }).toString()
  })

  if (!response.ok) {
    throw new Error(`Token refresh failed: ${response.status}`)
  }

  const data = await response.json()
  onTokenUpdate(data.access_token, data.refresh_token)
  return data.access_token
}
