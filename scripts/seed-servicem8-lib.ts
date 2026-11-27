// ServiceM8 seed library: API client + orchestrator.
// Tested by tests/scripts/seed-servicem8-lib.test.ts.
//
// ServiceM8 api_1.0 conventions:
// - Auth: X-API-Key header (per-account key)
// - POST to e.g. /company.json returns 200 with the created record's uuid in
//   the `x-record-uuid` response header. Body is an empty object.
// - GET /company.json returns a bare JSON array (no wrapping key).
// - 429 includes a `Retry-After` header in seconds.

const SM8_BASE = 'https://api.servicem8.com/api_1.0'

export type SM8Client = {
  listCompanies(): Promise<ExistingRecord[]>
  listStaff(): Promise<ExistingRecord[]>
  listJobs(): Promise<ExistingRecord[]>
  listActivities(): Promise<ExistingRecord[]>
  createCompany(props: Record<string, unknown>): Promise<string>
  createStaff(props: Record<string, unknown>): Promise<string>
  createJob(props: Record<string, unknown>): Promise<string>
  createActivity(props: Record<string, unknown>): Promise<string>
}

export type ExistingRecord = Record<string, unknown> & { uuid: string }

export function createSM8Client(
  apiKey: string,
  fetchFn: typeof fetch = fetch
): SM8Client {
  const headers = {
    'X-API-Key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }

  async function get(path: string, retries = 0): Promise<ExistingRecord[]> {
    const res = await fetchFn(`${SM8_BASE}${path}`, { headers })
    if (res.status === 429) {
      if (retries >= 1) throw new Error(`ServiceM8 429 at GET ${path} after retry`)
      await waitForRetryAfter(res)
      return get(path, retries + 1)
    }
    if (!res.ok) {
      throw new Error(`ServiceM8 ${res.status} at GET ${path}: ${await res.text()}`)
    }
    const data = await res.json()
    return Array.isArray(data) ? (data as ExistingRecord[]) : []
  }

  async function post(path: string, body: unknown, retries = 0): Promise<string> {
    const res = await fetchFn(`${SM8_BASE}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    })
    if (res.status === 429) {
      if (retries >= 1) throw new Error(`ServiceM8 429 at POST ${path} after retry`)
      await waitForRetryAfter(res)
      return post(path, body, retries + 1)
    }
    if (!res.ok) {
      throw new Error(`ServiceM8 ${res.status} at POST ${path}: ${await res.text()}`)
    }
    // ServiceM8 returns the newly-minted uuid in the x-record-uuid header.
    const uuid = res.headers.get('x-record-uuid')
    if (!uuid) throw new Error(`ServiceM8 POST ${path}: missing x-record-uuid header`)
    return uuid
  }

  return {
    listCompanies: () => get('/company.json'),
    listStaff: () => get('/staff.json'),
    listJobs: () => get('/job.json'),
    listActivities: () => get('/jobactivity.json'),
    createCompany: (p) => post('/company.json', p),
    createStaff: (p) => post('/staff.json', p),
    createJob: (p) => post('/job.json', p),
    createActivity: (p) => post('/jobactivity.json', p)
  }
}

async function waitForRetryAfter(res: Response): Promise<void> {
  const raw = parseInt(res.headers.get('Retry-After') ?? '10', 10)
  const wait = Number.isFinite(raw) ? Math.min(raw, 60) : 10
  await new Promise((r) => setTimeout(r, wait * 1000))
}

// ----- Fixtures -----------------------------------------------------------

export type ClientFixture = {
  clientKey: string
  overlap: boolean
  properties: Record<string, unknown>
}

export type StaffFixture = { staffKey: string; properties: Record<string, unknown> }

export type JobFixture = {
  jobKey: string
  clientKey: string
  properties: Record<string, unknown>
}

export type ActivityFixture = {
  jobKey: string
  staffKey: string
  start_date: string
  end_date: string
  activity_was_scheduled: number
  activity_type: string
}

export type SeedFixtures = {
  clients: ClientFixture[]
  staff: StaffFixture[]
  jobs: JobFixture[]
  activities: ActivityFixture[]
}

export type SeedSummary = {
  clientsCreated: number
  clientsSkipped: number
  staffCreated: number
  staffSkipped: number
  jobsCreated: number
  jobsSkipped: number
  activitiesCreated: number
  activitiesSkipped: number
  overlapNames: string[]
}

// ----- Orchestrator -------------------------------------------------------

// Idempotency strategy: we look up existing records by a stable natural key
// (name+email for companies, email for staff, generated_job_id pattern for
// jobs) before POSTing. A rerun against a partially-seeded account should
// only POST the records that didn't land the first time.
//
// Jobs can't be uniquely identified by any single field ServiceM8 exposes —
// they carry only a server-assigned uuid and a human job_id. We key jobs by
// `company_uuid + work_done_description` which is stable across reruns of
// the same fixture and doesn't collide for the data we seed.

export async function seedAll(
  client: SM8Client,
  fixtures: SeedFixtures,
  onProgress?: (step: string, detail: string) => void
): Promise<SeedSummary> {
  const log = (step: string, detail: string) => {
    console.log(`[sm8-seed] ${step}: ${detail}`)
    onProgress?.(step, detail)
  }

  // Pre-flight: all clientKeys referenced by jobs must exist.
  const validClientKeys = new Set(fixtures.clients.map((c) => c.clientKey))
  for (const j of fixtures.jobs) {
    if (!validClientKeys.has(j.clientKey)) {
      throw new Error(`Unknown clientKey in jobs: ${j.clientKey}`)
    }
  }
  const validJobKeys = new Set(fixtures.jobs.map((j) => j.jobKey))
  const validStaffKeys = new Set(fixtures.staff.map((s) => s.staffKey))
  for (const a of fixtures.activities) {
    if (!validJobKeys.has(a.jobKey)) throw new Error(`Unknown jobKey: ${a.jobKey}`)
    if (!validStaffKeys.has(a.staffKey)) throw new Error(`Unknown staffKey: ${a.staffKey}`)
  }

  const summary: SeedSummary = {
    clientsCreated: 0, clientsSkipped: 0,
    staffCreated: 0, staffSkipped: 0,
    jobsCreated: 0, jobsSkipped: 0,
    activitiesCreated: 0, activitiesSkipped: 0,
    overlapNames: []
  }

  // ----- Clients --------------------------------------------------------
  // NB: ServiceM8's /company endpoint silently drops email, mobile, phone,
  // city, state, post_code — those fields live on associated companycontact
  // records, not on the company itself. So our idempotency key is NAME ONLY
  // (ServiceM8 enforces name uniqueness across active records anyway, so the
  // name is as specific as we can get server-side). The fixture-side email
  // and phone are still POSTed for forward-compat in case ServiceM8 adds
  // them, and the entity matcher will pick them up via companycontact sync.
  log('clients', 'Fetching existing…')
  const existingCompanies = await client.listCompanies()
  const companyByKey = new Map<string, string>() // lowercased name → uuid
  for (const c of existingCompanies) {
    const key = companyKey(c.name as string | null)
    if (key) companyByKey.set(key, c.uuid)
  }

  const clientKeyToUuid = new Map<string, string>()
  for (const cf of fixtures.clients) {
    const key = companyKey(cf.properties.name as string)
    const existing = key ? companyByKey.get(key) : undefined
    if (existing) {
      clientKeyToUuid.set(cf.clientKey, existing)
      summary.clientsSkipped++
      continue
    }
    const uuid = await client.createCompany(cf.properties)
    clientKeyToUuid.set(cf.clientKey, uuid)
    summary.clientsCreated++
    if (cf.overlap) summary.overlapNames.push(cf.properties.name as string)
  }
  log('clients', `${summary.clientsCreated} created, ${summary.clientsSkipped} skipped`)

  // ----- Staff ----------------------------------------------------------
  log('staff', 'Fetching existing…')
  const existingStaff = await client.listStaff()
  const staffByEmail = new Map<string, string>()
  for (const s of existingStaff) {
    const email = (s.email as string | null)?.trim().toLowerCase()
    if (email) staffByEmail.set(email, s.uuid)
  }

  const staffKeyToUuid = new Map<string, string>()
  for (const sf of fixtures.staff) {
    const email = (sf.properties.email as string).trim().toLowerCase()
    const existing = staffByEmail.get(email)
    if (existing) {
      staffKeyToUuid.set(sf.staffKey, existing)
      summary.staffSkipped++
      continue
    }
    const uuid = await client.createStaff(sf.properties)
    staffKeyToUuid.set(sf.staffKey, uuid)
    summary.staffCreated++
  }
  log('staff', `${summary.staffCreated} created, ${summary.staffSkipped} skipped`)

  // ----- Jobs -----------------------------------------------------------
  log('jobs', 'Fetching existing…')
  const existingJobs = await client.listJobs()
  const jobByCompanyDesc = new Map<string, string>()
  for (const j of existingJobs) {
    const k = `${j.company_uuid ?? ''}|${j.work_done_description ?? ''}`
    if (k !== '|') jobByCompanyDesc.set(k, j.uuid)
  }

  const jobKeyToUuid = new Map<string, string>()
  for (const jf of fixtures.jobs) {
    const companyUuid = clientKeyToUuid.get(jf.clientKey)
    if (!companyUuid) throw new Error(`Job ${jf.jobKey} has no resolved company_uuid`)
    const desc = jf.properties.work_done_description ?? ''
    const lookupKey = `${companyUuid}|${desc}`
    const existing = jobByCompanyDesc.get(lookupKey)
    if (existing) {
      jobKeyToUuid.set(jf.jobKey, existing)
      summary.jobsSkipped++
      continue
    }
    const uuid = await client.createJob({ ...jf.properties, company_uuid: companyUuid })
    jobKeyToUuid.set(jf.jobKey, uuid)
    summary.jobsCreated++
  }
  log('jobs', `${summary.jobsCreated} created, ${summary.jobsSkipped} skipped`)

  // ----- Activities -----------------------------------------------------
  log('activities', 'Fetching existing…')
  const existingActivities = await client.listActivities()
  const activityKeys = new Set<string>()
  for (const a of existingActivities) {
    activityKeys.add(`${a.job_uuid}|${a.staff_uuid}|${a.start_date}`)
  }

  for (const af of fixtures.activities) {
    const jobUuid = jobKeyToUuid.get(af.jobKey)
    const staffUuid = staffKeyToUuid.get(af.staffKey)
    if (!jobUuid || !staffUuid) {
      throw new Error(`Activity missing uuids: job=${af.jobKey} staff=${af.staffKey}`)
    }
    const lookupKey = `${jobUuid}|${staffUuid}|${af.start_date}`
    if (activityKeys.has(lookupKey)) {
      summary.activitiesSkipped++
      continue
    }
    await client.createActivity({
      job_uuid: jobUuid,
      staff_uuid: staffUuid,
      start_date: af.start_date,
      end_date: af.end_date,
      activity_was_scheduled: af.activity_was_scheduled,
      activity_type: af.activity_type
    })
    summary.activitiesCreated++
  }
  log('activities', `${summary.activitiesCreated} created, ${summary.activitiesSkipped} skipped`)

  return summary
}

// Normalise company name so reruns hit the existing uuid rather than double-
// creating. ServiceM8 enforces name uniqueness across active records, so we
// can't be more specific than this server-side anyway.
function companyKey(name: string | null): string | null {
  const n = name?.trim().toLowerCase()
  if (!n) return null
  return n
}
