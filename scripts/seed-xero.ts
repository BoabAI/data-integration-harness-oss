// CLI entry point for `npm run seed:xero`.
// Seeds a real Xero account with ~1 year of realistic synthetic business data.
//
// Usage:
//   XERO_SEED_CLIENT_ID=xxx npm run seed:xero
// or with an existing token:
//   XERO_ACCESS_TOKEN=x XERO_TENANT_ID=y npm run seed:xero

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toXero } from '../src/main/projectors/to-xero'
import type { Business } from '../src/main/projectors/types'

const BASE_URL = 'https://api.xero.com/api.xro/2.0'

interface XeroHeaders { Authorization: string; 'xero-tenant-id': string; 'Content-Type': string; Accept: string }

function makeHeaders(accessToken: string, tenantId: string): XeroHeaders {
  return {
    Authorization: `Bearer ${accessToken}`,
    'xero-tenant-id': tenantId,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }
}

async function xeroGet(path: string, headers: XeroHeaders): Promise<any> {
  const res = await fetch(`${BASE_URL}${path}`, { headers })
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('Retry-After') || '5', 10)
    console.log(`[xero-seed] Rate limited, waiting ${retryAfter}s...`)
    await sleep(retryAfter * 1000)
    return xeroGet(path, headers)
  }
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status} ${await res.text()}`)
  return res.json()
}

async function xeroPut(path: string, body: any, headers: XeroHeaders): Promise<any> {
  await sleep(1000) // rate limit safety
  const res = await fetch(`${BASE_URL}${path}`, { method: 'PUT', headers, body: JSON.stringify(body) })
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('Retry-After') || '5', 10)
    console.log(`[xero-seed] Rate limited, waiting ${retryAfter}s...`)
    await sleep(retryAfter * 1000)
    return xeroPut(path, body, headers)
  }
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`PUT ${path} failed: ${res.status} ${text}`)
  }
  return res.json()
}

async function xeroPost(path: string, body: any, headers: XeroHeaders): Promise<any> {
  await sleep(1000)
  const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('Retry-After') || '5', 10)
    console.log(`[xero-seed] Rate limited, waiting ${retryAfter}s...`)
    await sleep(retryAfter * 1000)
    return xeroPost(path, body, headers)
  }
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`POST ${path} failed: ${res.status} ${text}`)
  }
  return res.json()
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}


interface InvoiceData {
  contactName: string
  invoiceNumber: string
  type: 'ACCREC' | 'ACCPAY'
  targetStatus: 'DRAFT' | 'AUTHORISED' | 'PAID'
  date: string
  dueDate: string
  lineItems: { Description: string; Quantity: number; UnitAmount: number; AccountCode: string }[]
  reference?: string
}

interface SeedContact { name: string; email: string; phone: string }

// The seed data is derived from the canonical dataset: every business with
// inXero=true projects (via toXero) into one Xero contact plus its invoice
// history. The Xero contact Name is identical to the HubSpot company name —
// that exact-name pair is what the entity-matcher links on. The canonical
// dataset has no suppliers, so every invoice is an ACCREC sales invoice.
function loadCanonicalXero(): { contacts: SeedContact[]; invoices: InvoiceData[] } {
  const businesses: Business[] = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tests/fixtures/canonical/businesses.json'), 'utf8')
  )
  const contacts: SeedContact[] = []
  const invoices: InvoiceData[] = []
  for (const b of businesses) {
    const { contact, invoices: invs } = toXero(b)
    if (!contact) continue
    contacts.push({
      name: contact.Name,
      email: contact.EmailAddress,
      phone: contact.Phones[0]?.PhoneNumber ?? ''
    })
    for (const inv of invs) {
      invoices.push({
        contactName: inv.Contact.Name,
        invoiceNumber: inv.InvoiceNumber,
        type: 'ACCREC',
        targetStatus: inv.Status,
        date: inv.Date,
        dueDate: inv.DueDate,
        lineItems: inv.LineItems.map(li => ({
          Description: li.Description,
          Quantity: li.Quantity,
          UnitAmount: li.UnitAmount,
          AccountCode: li.AccountCode
        })),
        reference: inv.Reference
      })
    }
  }
  return { contacts, invoices }
}


// ============================================================================
// MAIN SEED FUNCTION
// ============================================================================

export async function seedXeroApi(
  accessToken: string,
  tenantId: string,
  onProgress?: (step: string, detail: string) => void
): Promise<{ success: boolean; error?: string; summary?: string }> {
  const headers = makeHeaders(accessToken, tenantId)
  const log = (step: string, detail: string) => {
    console.log(`[xero-seed] ${step}: ${detail}`)
    onProgress?.(step, detail)
  }

  try {
    // Phase 1: Find existing account codes to use
    log('accounts', 'Finding account codes...')
    const existingAccounts = await xeroGet('/Accounts', headers)
    const accounts = existingAccounts.Accounts as any[]

    const findAccount = (type: string, fallbackType?: string): string => {
      const match = accounts.find((a: any) => a.Type === type && a.Status === 'ACTIVE')
      if (match) return match.Code
      if (fallbackType) {
        const fallback = accounts.find((a: any) => a.Type === fallbackType && a.Status === 'ACTIVE')
        if (fallback) return fallback.Code
      }
      return accounts.find((a: any) => a.Status === 'ACTIVE')?.Code ?? '200'
    }

    const revenueCode = findAccount('REVENUE')
    const directCostCode = findAccount('DIRECTCOSTS', 'EXPENSE')
    const expenseCode = findAccount('EXPENSE', 'OVERHEADS')
    log('accounts', `Revenue: ${revenueCode}, Direct costs: ${directCostCode}, Expenses: ${expenseCode}`)

    // Map our account codes to real ones
    const accountMap: Record<string, string> = {
      '200': revenueCode,
      '210': revenueCode,
      '220': revenueCode,
      '300': directCostCode,
      '400': expenseCode,
    }

    // Find bank account for payments
    const bankAccounts = accounts.filter((a: any) => a.Type === 'BANK' && a.Status === 'ACTIVE')
    if (bankAccounts.length === 0) {
      return { success: false, error: 'No bank account found in Xero. Please create one first (e.g. a checking account).' }
    }
    const bankAccountId = bankAccounts[0].AccountID
    const bankAccountCode = bankAccounts[0].Code
    log('accounts', `Using bank account: ${bankAccountId} / ${bankAccountCode} (${bankAccounts[0].Name})`)

    // Phase 2: Create contacts
    const { contacts, invoices: allInvoices } = loadCanonicalXero()
    log('contacts', 'Checking existing contacts...')
    const existingContacts = await xeroGet('/Contacts?page=1', headers)
    const existingContactMap = new Map<string, string>()
    for (const c of existingContacts.Contacts || []) {
      existingContactMap.set(c.Name, c.ContactID)
    }

    const contactsToCreate = contacts.filter(c => !existingContactMap.has(c.name))
    if (contactsToCreate.length > 0) {
      log('contacts', `Creating ${contactsToCreate.length} contacts...`)
      // Xero PUT /Contacts accepts batch
      const payload = {
        Contacts: contactsToCreate.map(c => ({
          Name: c.name,
          EmailAddress: c.email,
          Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: c.phone }]
        }))
      }
      const result = await xeroPut('/Contacts', payload, headers)
      for (const c of result.Contacts || []) {
        existingContactMap.set(c.Name, c.ContactID)
      }
      log('contacts', `Created ${contactsToCreate.length} contacts`)
    } else {
      log('contacts', 'All contacts already exist')
    }

    // Verify all contacts have IDs
    const contactIdMap = existingContactMap
    for (const c of contacts) {
      if (!contactIdMap.has(c.name)) {
        return { success: false, error: `Contact "${c.name}" missing after creation` }
      }
    }

    // Phase 3: Create invoices
    log('invoices', `Generated ${allInvoices.length} invoices, checking existing...`)

    // Check which invoices already exist
    const existingInvoicesData = await xeroGet('/Invoices?page=1&pageSize=100', headers)
    const existingInvNumbers = new Set<string>()
    for (const inv of existingInvoicesData.Invoices || []) {
      existingInvNumbers.add(inv.InvoiceNumber)
    }
    // Check page 2 if needed
    if ((existingInvoicesData.Invoices || []).length === 100) {
      const page2 = await xeroGet('/Invoices?page=2&pageSize=100', headers)
      for (const inv of page2.Invoices || []) {
        existingInvNumbers.add(inv.InvoiceNumber)
      }
    }

    const invoicesToCreate = allInvoices.filter(inv => !existingInvNumbers.has(inv.invoiceNumber))
    log('invoices', `${invoicesToCreate.length} invoices to create (${existingInvNumbers.size} already exist)`)

    // Create in batches of 50 (Xero limit) — DRAFT first, then AUTHORISED
    const draftInvoices = invoicesToCreate.filter(inv => inv.targetStatus === 'DRAFT')
    const authInvoices = invoicesToCreate.filter(inv => inv.targetStatus !== 'DRAFT')

    const createdInvoiceIds = new Map<string, string>() // invoiceNumber -> InvoiceID

    for (const batch of [draftInvoices, authInvoices]) {
      if (batch.length === 0) continue
      const status = batch === draftInvoices ? 'DRAFT' : 'AUTHORISED'

      // Process in chunks of 50
      for (let i = 0; i < batch.length; i += 50) {
        const chunk = batch.slice(i, i + 50)
        log('invoices', `Creating ${status} invoices ${i + 1}-${i + chunk.length} of ${batch.length}...`)

        const payload = {
          Invoices: chunk.map(inv => ({
            Type: inv.type,
            Contact: { ContactID: contactIdMap.get(inv.contactName) },
            InvoiceNumber: inv.invoiceNumber,
            Date: inv.date,
            DueDate: inv.dueDate,
            Status: status,
            LineItems: inv.lineItems.map(li => ({ ...li, AccountCode: accountMap[li.AccountCode] || li.AccountCode })),
            Reference: inv.reference || undefined,
            CurrencyCode: 'AUD'
          }))
        }

        const result = await xeroPut('/Invoices', payload, headers)
        for (const inv of result.Invoices || []) {
          createdInvoiceIds.set(inv.InvoiceNumber, inv.InvoiceID)
        }
      }
    }

    log('invoices', `Created ${createdInvoiceIds.size} invoices`)

    // Phase 4: Create payments for PAID invoices
    // Re-fetch all invoices to get IDs for ones that already existed
    const allXeroInvoices = new Map<string, { id: string; status: string; amountDue: number }>()
    let page = 1
    while (true) {
      const data = await xeroGet(`/Invoices?page=${page}&pageSize=100`, headers)
      for (const inv of data.Invoices || []) {
        allXeroInvoices.set(inv.InvoiceNumber, { id: inv.InvoiceID, status: inv.Status, amountDue: inv.AmountDue })
      }
      if ((data.Invoices || []).length < 100) break
      page++
    }

    const paidInvoices = allInvoices.filter(inv => inv.targetStatus === 'PAID')
    log('payments', `Creating payments for ${paidInvoices.length} invoices...`)

    let paymentCount = 0
    for (const inv of paidInvoices) {
      const xeroInv = allXeroInvoices.get(inv.invoiceNumber)
      if (!xeroInv) continue
      if (xeroInv.status === 'PAID') { paymentCount++; continue } // already paid
      if (xeroInv.amountDue <= 0) { paymentCount++; continue }
      const invoiceId = xeroInv.id

      const total = xeroInv.amountDue

      try {
        await xeroPut('/Payments', {
          Invoice: { InvoiceID: invoiceId },
          Account: { AccountID: bankAccountId },
          Date: inv.dueDate,
          Amount: total
        }, headers)
        paymentCount++
        if (paymentCount % 10 === 0) {
          log('payments', `${paymentCount}/${paidInvoices.length} payments created`)
        }
      } catch (err: any) {
        // Payment may fail if already paid — skip
        console.warn(`[xero-seed] Payment for ${inv.invoiceNumber} failed: ${err.message}`)
      }
    }

    log('payments', `Created ${paymentCount} payments`)

    const summary = `Seeded Xero: ${contacts.length} contacts, ${allInvoices.length} invoices, ${paymentCount} payments`
    log('complete', summary)
    return { success: true, summary }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
}

// Standalone OAuth PKCE flow for the seed script
// Uses a separate Xero app with write scopes
async function seedOAuthFlow(clientId: string): Promise<{ accessToken: string; tenantId: string }> {
  const { createServer } = await import('http')
  const { randomBytes, createHash } = await import('crypto')
  const { execSync } = await import('child_process')

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')

  const authUrl = new URL('https://login.xero.com/identity/connect/authorize')
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('client_id', clientId)
  authUrl.searchParams.set('redirect_uri', 'http://localhost:3000/callback')
  authUrl.searchParams.set('scope', 'openid profile email offline_access accounting.contacts accounting.invoices accounting.payments accounting.settings.read')
  authUrl.searchParams.set('code_challenge', challenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('state', state)

  // Start server, wait for it to be ready, then open browser
  const server = createServer()
  const codePromise = new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => { server.close(); reject(new Error('OAuth timed out')) }, 120_000)
    server.on('request', (req, res) => {
      const url = new URL(req.url!, 'http://localhost:3000')
      if (url.pathname !== '/callback') { res.writeHead(404); res.end(); return }
      const returnedState = url.searchParams.get('state')
      const authCode = url.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><body><h2>Seed data authorized! You can close this window.</h2></body></html>')
      clearTimeout(timeout)
      server.close()
      if (returnedState !== state) { reject(new Error('State mismatch')); return }
      if (!authCode) { reject(new Error('No auth code')); return }
      resolve(authCode)
    })
  })

  await new Promise<void>(resolve => server.listen(3000, resolve))
  const openCmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
  execSync(`${openCmd} "${authUrl.toString()}"`)
  console.log('[xero-seed] Browser opened — authorize the seed app in Xero')

  const code = await codePromise

  // Exchange code for tokens
  const tokenRes = await fetch('https://identity.xero.com/connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:3000/callback',
      code_verifier: verifier,
      client_id: clientId
    }).toString()
  })
  if (!tokenRes.ok) throw new Error(`Token exchange failed: ${tokenRes.status}`)
  const tokens = await tokenRes.json()

  // Get tenant ID
  const connRes = await fetch('https://api.xero.com/connections', {
    headers: { Authorization: `Bearer ${tokens.access_token}` }
  })
  if (!connRes.ok) throw new Error('Failed to fetch Xero orgs')
  const connections = await connRes.json()
  if (!connections.length) throw new Error('No Xero orgs found')

  // Cache tokens for reuse
  const { writeFileSync } = await import('fs')
  writeFileSync(TOKEN_CACHE_PATH, JSON.stringify({
    refresh_token: tokens.refresh_token,
    tenant_id: connections[0].tenantId,
    client_id: clientId
  }))
  console.log('[xero-seed] Tokens cached for future runs')

  return { accessToken: tokens.access_token, tenantId: connections[0].tenantId }
}

const TOKEN_CACHE_PATH = '.xero-seed-tokens.json'

async function getOrRefreshToken(clientId: string): Promise<{ accessToken: string; tenantId: string }> {
  const { existsSync, readFileSync, writeFileSync } = await import('fs')

  if (!existsSync(TOKEN_CACHE_PATH)) {
    console.log('[xero-seed] No cached tokens, starting OAuth flow...')
    return seedOAuthFlow(clientId)
  }

  const cached = JSON.parse(readFileSync(TOKEN_CACHE_PATH, 'utf-8'))
  if (cached.client_id !== clientId) {
    console.log('[xero-seed] Client ID changed, starting fresh OAuth flow...')
    return seedOAuthFlow(clientId)
  }

  console.log('[xero-seed] Refreshing access token from cache...')
  const res = await fetch('https://identity.xero.com/connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: cached.refresh_token
    }).toString()
  })

  if (!res.ok) {
    console.log('[xero-seed] Refresh failed, starting fresh OAuth flow...')
    return seedOAuthFlow(clientId)
  }

  const tokens = await res.json()

  // Update cache with new refresh token (single-use)
  writeFileSync(TOKEN_CACHE_PATH, JSON.stringify({
    refresh_token: tokens.refresh_token,
    tenant_id: cached.tenant_id,
    client_id: clientId
  }))

  return { accessToken: tokens.access_token, tenantId: cached.tenant_id }
}

// CLI entrypoint: XERO_SEED_CLIENT_ID=xxx npm run seed:xero
if (typeof process !== 'undefined' && process.argv[1]?.endsWith('seed-xero.ts')) {
  const clientId = process.env.XERO_SEED_CLIENT_ID
  if (!clientId) {
    console.error('Set XERO_SEED_CLIENT_ID env var (Client ID from your Xero seed app)')
    process.exit(1)
  }
  getOrRefreshToken(clientId).then(({ accessToken, tenantId }) => {
    return seedXeroApi(accessToken, tenantId)
  }).then(result => {
    console.log(result)
    process.exit(result.success ? 0 : 1)
  }).catch(err => {
    console.error(err.message)
    process.exit(1)
  })
}
