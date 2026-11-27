import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { toXero } from '../../src/main/projectors/to-xero'
import type { Business } from '../../src/main/projectors/types'

// Deterministic generator: seeded from each row's key, identical output across
// re-runs so JSON diffs are reviewable.

interface ServiceM8SeedClient {
  clientKey: string
  overlap: boolean
  properties: {
    name: string
    abn_number: string | null
    email: string | null
    mobile: string | null
    phone: string | null
    address: string | null
    city: string | null
    state: string | null
    post_code: string | null
    country: string | null
  }
}

// FNV-1a 32-bit hash for deterministic seeds from string keys.
function hash32(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

// Mulberry32 PRNG - small, deterministic, good enough for fixtures.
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

function pick<T>(rng: () => number, arr: T[]): T {
  return arr[Math.floor(rng() * arr.length)]
}

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function isoDateTime(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ')
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
}

const repoRoot = join(__dirname, '..', '..')
const dataDir = join(__dirname, 'data')

const sm8Seed: ServiceM8SeedClient[] = JSON.parse(
  readFileSync(join(repoRoot, 'tests/fixtures/servicem8-seed/clients.json'), 'utf8')
)

// Anchor "now" deterministically so generated dates do not drift.
const NOW = new Date('2026-05-01T00:00:00Z')

// ---------- Xero ----------

// Xero contacts + invoices are projected from the canonical dataset: every
// inXero business yields one contact (Name identical to the HubSpot company
// name, the entity-matcher's join key) plus its deterministic invoice history.
const businesses: Business[] = JSON.parse(
  readFileSync(join(repoRoot, 'tests/fixtures/canonical/businesses.json'), 'utf8')
)

const xeroContacts: unknown[] = []
const xeroInvoices: unknown[] = []
for (const b of businesses) {
  const { contact, invoices } = toXero(b)
  if (contact) xeroContacts.push(contact)
  for (const inv of invoices) xeroInvoices.push(inv)
}

writeJson(join(dataDir, 'xero', 'contacts.json'), { Contacts: xeroContacts })
writeJson(join(dataDir, 'xero', 'invoices.json'), { Invoices: xeroInvoices })

// ---------- ServiceM8 ----------

const sm8Clients = sm8Seed.map((c, idx) => {
  const editDate = new Date(NOW)
  editDate.setUTCDate(editDate.getUTCDate() - idx)
  return {
    uuid: `sm8c-${c.clientKey}`,
    active: 1,
    name: c.properties.name,
    abn_number: c.properties.abn_number,
    email: c.properties.email,
    mobile: c.properties.mobile,
    phone: c.properties.phone,
    address: c.properties.address,
    city: c.properties.city,
    state: c.properties.state,
    post_code: c.properties.post_code,
    country: c.properties.country,
    edit_date: isoDateTime(editDate)
  }
})

writeJson(join(dataDir, 'servicem8', 'clients.json'), sm8Clients)

const queues = [
  { uuid: 'q-intake', name: 'Intake', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'q-dispatch', name: 'Dispatch', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'q-archive', name: 'Archived', active: 0, edit_date: isoDateTime(NOW) }
]
writeJson(join(dataDir, 'servicem8', 'queue.json'), queues)

const categories = [
  { uuid: 'cat-plumb', name: 'Plumbing', colour: '#3498db', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'cat-elec', name: 'Electrical', colour: '#e74c3c', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'cat-build', name: 'Building', colour: '#27ae60', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'cat-clean', name: 'Cleaning', colour: '#9b59b6', active: 1, edit_date: isoDateTime(NOW) },
  { uuid: 'cat-other', name: 'Other', colour: '#7f8c8d', active: 1, edit_date: isoDateTime(NOW) }
]
writeJson(join(dataDir, 'servicem8', 'category.json'), categories)

const staffSeeds = [
  { uuid: 's-alice', first: 'Alice', last: 'Turner', email: 'alice@example.test', role: 'Technician' },
  { uuid: 's-bob', first: 'Bob', last: 'Nguyen', email: 'bob@example.test', role: 'Manager' },
  { uuid: 's-carol', first: 'Carol', last: 'Smith', email: 'carol@example.test', role: 'Technician' },
  { uuid: 's-dan', first: 'Dan', last: 'Wright', email: 'dan@example.test', role: 'Technician' },
  { uuid: 's-eve', first: 'Eve', last: 'Patel', email: 'eve@example.test', role: 'Office' }
]
const staff = staffSeeds.map((s, idx) => ({
  uuid: s.uuid,
  first: s.first,
  last: s.last,
  email: s.email,
  mobile: '04' + String(20000000 + idx * 100001),
  phone: null,
  security_role: s.role,
  active: 1,
  edit_date: isoDateTime(NOW)
}))
writeJson(join(dataDir, 'servicem8', 'staff.json'), staff)

const jobStatuses = ['Quote', 'Work Order', 'Completed', 'Invoice'] as const
const jobs: any[] = []
const materials: any[] = []
const activities: any[] = []
const invoices: any[] = []
const payments: any[] = []
let jobSeq = 1
let matSeq = 1
let actSeq = 1
let invSeq2 = 1
let paySeq = 1

for (const c of sm8Clients) {
  const rng = makeRng(hash32('sm8j:' + c.uuid))
  const jobCount = randInt(rng, 3, 6)
  for (let j = 0; j < jobCount; j++) {
    const status = pick(rng, jobStatuses as unknown as string[])
    const date = new Date(NOW)
    date.setUTCMonth(date.getUTCMonth() - randInt(rng, 0, 11))
    date.setUTCDate(randInt(rng, 1, 28))
    const total = round2(200 + rng() * 4800)
    const jobUuid = `j-${String(jobSeq++).padStart(5, '0')}`
    jobs.push({
      uuid: jobUuid,
      generated_job_id: String(1000 + jobSeq),
      company_uuid: c.uuid,
      status,
      job_address: c.address ? `${c.address}, ${c.city ?? ''} ${c.state ?? ''} ${c.post_code ?? ''}`.trim() : null,
      date: isoDate(date),
      queue_uuid: pick(rng, ['q-intake', 'q-dispatch']),
      category_uuid: pick(rng, ['cat-plumb', 'cat-elec', 'cat-build', 'cat-clean', 'cat-other']),
      total_invoice_amount: total,
      work_done_description: `Job for ${c.name}: ${pick(rng, ['inspection', 'repair', 'install', 'maintenance', 'callout'])}`,
      payment_method: status === 'Completed' || status === 'Invoice' ? pick(rng, ['EFT', 'Card', 'Cash']) : null,
      edit_date: isoDateTime(date)
    })

    const matCount = randInt(rng, 1, 4)
    for (let m = 0; m < matCount; m++) {
      const qty = randInt(rng, 1, 5)
      const cost = round2(5 + rng() * 80)
      materials.push({
        uuid: `m-${String(matSeq++).padStart(5, '0')}`,
        job_uuid: jobUuid,
        name: pick(rng, ['Pipe fitting', 'Cable run', 'Switch', 'Valve', 'Sealant', 'Labour hour']),
        description: '',
        quantity: qty,
        cost,
        price: round2(cost * (1.5 + rng() * 0.8)),
        tax_rate: 0.10,
        category_uuid: pick(rng, ['cat-plumb', 'cat-elec', 'cat-build']),
        edit_date: isoDateTime(date)
      })
    }

    const actCount = randInt(rng, 1, 3)
    for (let a = 0; a < actCount; a++) {
      const start = new Date(date)
      start.setUTCHours(8 + a * 2, 0, 0, 0)
      const end = new Date(start)
      end.setUTCHours(end.getUTCHours() + randInt(rng, 1, 4))
      activities.push({
        uuid: `a-${String(actSeq++).padStart(5, '0')}`,
        job_uuid: jobUuid,
        staff_uuid: pick(rng, staff.map((s) => s.uuid)),
        start_date: isoDateTime(start),
        end_date: isoDateTime(end),
        activity_was_scheduled: 1,
        activity_type: pick(rng, ['SiteVisit', 'AdhocVisit', 'Travel']),
        edit_date: isoDateTime(end)
      })
    }

    if (status === 'Completed' || status === 'Invoice') {
      const invDate = new Date(date)
      invDate.setUTCDate(invDate.getUTCDate() + 1)
      const dueDate = new Date(invDate)
      dueDate.setUTCDate(dueDate.getUTCDate() + 30)
      const paid = rng() < 0.7
      const invUuid = `i-${String(invSeq2++).padStart(5, '0')}`
      invoices.push({
        uuid: invUuid,
        company_uuid: c.uuid,
        job_uuid: jobUuid,
        invoice_number: `INV-${2000 + invSeq2}`,
        invoice_status: paid ? 'Paid' : 'Sent',
        invoice_date: isoDate(invDate),
        due_date: isoDate(dueDate),
        total_amount: total,
        amount_outstanding: paid ? 0 : total,
        edit_date: isoDateTime(invDate)
      })
      if (paid) {
        const payDate = new Date(invDate)
        payDate.setUTCDate(payDate.getUTCDate() + randInt(rng, 1, 28))
        payments.push({
          uuid: `p-${String(paySeq++).padStart(5, '0')}`,
          invoice_uuid: invUuid,
          job_uuid: jobUuid,
          amount: total,
          payment_date: isoDate(payDate),
          payment_method: pick(rng, ['EFT', 'Card', 'Cash']),
          notes: 'Paid in full',
          edit_date: isoDateTime(payDate)
        })
      }
    }
  }
}

writeJson(join(dataDir, 'servicem8', 'jobs.json'), jobs)
writeJson(join(dataDir, 'servicem8', 'jobmaterial.json'), materials)
writeJson(join(dataDir, 'servicem8', 'jobactivity.json'), activities)
writeJson(join(dataDir, 'servicem8', 'invoice.json'), invoices)
writeJson(join(dataDir, 'servicem8', 'jobpayment.json'), payments)

// eslint-disable-next-line no-console
console.log(
  `Wrote: ${xeroContacts.length} xero contacts, ${xeroInvoices.length} xero invoices, ` +
    `${sm8Clients.length} sm8 clients, ${jobs.length} jobs, ${materials.length} materials, ` +
    `${activities.length} activities, ${invoices.length} sm8 invoices, ${payments.length} payments`
)
