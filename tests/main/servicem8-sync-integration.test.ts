import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema, getLastSuccessfulSync } from '../../src/main/db'
import { runServiceM8Sync } from '../../src/main/servicem8'
import clientsPage1 from '../fixtures/servicem8/clients.json'
import clientsPage2 from '../fixtures/servicem8/clients-page2.json'
import jobsFixture from '../fixtures/servicem8/jobs.json'
import materialsFixture from '../fixtures/servicem8/job-materials.json'
import activitiesFixture from '../fixtures/servicem8/activities.json'
import invoicesFixture from '../fixtures/servicem8/invoices.json'
import paymentsFixture from '../fixtures/servicem8/payments.json'
import staffFixture from '../fixtures/servicem8/staff.json'
import queuesFixture from '../fixtures/servicem8/queues.json'
import categoriesFixture from '../fixtures/servicem8/categories.json'

// End-to-end integration test: exercises the real runServiceM8Sync pipeline
// against mocked ServiceM8 endpoints, verifying that the full customer-shaped
// flow (clients → jobs → materials → activities, with first-run backfill
// detached) produces the expected rows + referential integrity across tables.
//
// This is the "like a real customer uses it" test the project charter calls
// for — no unit-level shortcuts, just: stand up an empty DB, point the
// pipeline at canned API responses, assert what lands.

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

interface Route {
  // Matches on the URL substring for the endpoint being hit (e.g.
  // 'company.json'), plus optional guard on the paginated slice.
  endpoint: string
  match?: (url: string) => boolean
  body: any
}

/**
 * Mock ServiceM8's entire api_1.0 surface for the four entities we sync.
 * Each entity paginates with `$top`/`$skip`; after the final page of data we
 * return `[]` so syncEntity knows to stop.
 */
function createServiceM8Fetch(routes: Route[]): typeof fetch {
  return async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    for (const r of routes) {
      if (!url.includes(r.endpoint)) continue
      if (r.match && !r.match(url)) continue
      return new Response(JSON.stringify(r.body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    return new Response('Unmatched: ' + url, { status: 404 })
  }
}

function standardRoutes(): Route[] {
  return [
    // Clients: 2 pages of real data + an empty tail. First page is `skip=0`,
    // second is `skip=100` (pageSize default).
    { endpoint: 'company.json', match: (u) => u.includes('%24skip=0'), body: clientsPage1 },
    { endpoint: 'company.json', match: (u) => u.includes('%24skip=100'), body: clientsPage2 },
    { endpoint: 'company.json', match: (u) => u.includes('%24skip=200'), body: [] },

    // Reference data: staff, queues, categories.
    { endpoint: 'staff.json', match: (u) => u.includes('%24skip=0'), body: staffFixture },
    { endpoint: 'staff.json', match: (u) => u.includes('%24skip=100'), body: [] },
    { endpoint: 'queue.json', match: (u) => u.includes('%24skip=0'), body: queuesFixture },
    { endpoint: 'queue.json', match: (u) => u.includes('%24skip=100'), body: [] },
    { endpoint: 'category.json', match: (u) => u.includes('%24skip=0'), body: categoriesFixture },
    { endpoint: 'category.json', match: (u) => u.includes('%24skip=100'), body: [] },

    // Jobs: single page.
    { endpoint: 'job.json', match: (u) => u.includes('%24skip=0'), body: jobsFixture },
    { endpoint: 'job.json', match: (u) => u.includes('%24skip=100'), body: [] },

    // Materials: single page.
    { endpoint: 'jobmaterial.json', match: (u) => u.includes('%24skip=0'), body: materialsFixture },
    { endpoint: 'jobmaterial.json', match: (u) => u.includes('%24skip=100'), body: [] },

    // Activities: single page.
    { endpoint: 'jobactivity.json', match: (u) => u.includes('%24skip=0'), body: activitiesFixture },
    { endpoint: 'jobactivity.json', match: (u) => u.includes('%24skip=100'), body: [] },

    // Invoices: single page.
    { endpoint: 'invoice.json', match: (u) => u.includes('%24skip=0'), body: invoicesFixture },
    { endpoint: 'invoice.json', match: (u) => u.includes('%24skip=100'), body: [] },

    // Payments: single page.
    { endpoint: 'jobpayment.json', match: (u) => u.includes('%24skip=0'), body: paymentsFixture },
    { endpoint: 'jobpayment.json', match: (u) => u.includes('%24skip=100'), body: [] }
  ]
}

describe('ServiceM8 sync — full pipeline integration', () => {
  it('first-run: returns after clients+jobs+materials; activities land after backfill resolves', async () => {
    const fetchFn = createServiceM8Fetch(standardRoutes())
    let backfill: Promise<void> | undefined

    const result = await runServiceM8Sync({
      db,
      apiKey: 'test-api-key',
      fetchFn,
      onBackfillStarted: (p) => { backfill = p }
    })

    expect(result.success).toBe(true)
    expect(result.activitiesRanInline).toBe(false)

    // Clients/jobs/materials are inline — already populated at this point.
    const clientsCount = db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }
    expect(clientsCount.n).toBeGreaterThan(0)

    const jobsCount = db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number }
    expect(jobsCount.n).toBe(jobsFixture.length)

    const materialsCount = db.prepare('SELECT COUNT(*) AS n FROM job_materials').get() as { n: number }
    expect(materialsCount.n).toBe(materialsFixture.length)

    const invoicesCount = db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE source = 'servicem8'`).get() as { n: number }
    expect(invoicesCount.n).toBe(invoicesFixture.length)

    const paymentsCount = db.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }
    expect(paymentsCount.n).toBe(paymentsFixture.length)

    // Activities is detached — only complete after we await the hook.
    expect(backfill).toBeDefined()
    await backfill!

    const activitiesCount = db.prepare('SELECT COUNT(*) AS n FROM job_activities').get() as { n: number }
    expect(activitiesCount.n).toBe(activitiesFixture.length)
  })

  it('every entity row is scoped to source=servicem8', async () => {
    const fetchFn = createServiceM8Fetch(standardRoutes())
    let backfill: Promise<void> | undefined
    await runServiceM8Sync({
      db, apiKey: 'k', fetchFn,
      onBackfillStarted: (p) => { backfill = p }
    })
    await backfill!

    for (const table of ['clients', 'jobs', 'job_materials', 'job_activities', 'payments']) {
      const rows = db.prepare(`SELECT DISTINCT source FROM ${table}`).all() as { source: string }[]
      expect(rows).toEqual([{ source: 'servicem8' }])
    }
    // invoices may also contain Xero rows in production; here we just assert
    // that our sync added ServiceM8 rows and didn't accidentally stamp any
    // with a different source.
    const invoiceSources = db.prepare(
      `SELECT DISTINCT source FROM invoices`
    ).all() as { source: string }[]
    expect(invoiceSources).toEqual([{ source: 'servicem8' }])
  })

  it('cross-table FK-style references are intact (jobs.contact_source_id, materials+activities.job_source_id)', async () => {
    const fetchFn = createServiceM8Fetch(standardRoutes())
    let backfill: Promise<void> | undefined
    await runServiceM8Sync({
      db, apiKey: 'k', fetchFn,
      onBackfillStarted: (p) => { backfill = p }
    })
    await backfill!

    // Every job.contact_source_id that's non-null must resolve to a known client.
    const orphanJobs = db.prepare(`
      SELECT j.source_id FROM jobs j
      LEFT JOIN clients c ON c.source = 'servicem8' AND c.source_id = j.contact_source_id
      WHERE j.contact_source_id IS NOT NULL AND c.id IS NULL
    `).all()
    expect(orphanJobs).toEqual([])

    // Every material.job_source_id must resolve to a known job.
    const orphanMaterials = db.prepare(`
      SELECT m.source_id FROM job_materials m
      LEFT JOIN jobs j ON j.source = 'servicem8' AND j.source_id = m.job_source_id
      WHERE m.job_source_id IS NOT NULL AND j.id IS NULL
    `).all()
    expect(orphanMaterials).toEqual([])

    // Activities: a-0005 has a null job_uuid in the fixture (staff "Break"
    // activity unrelated to a job). Every NON-null join must resolve.
    const orphanActivities = db.prepare(`
      SELECT a.source_id FROM job_activities a
      LEFT JOIN jobs j ON j.source = 'servicem8' AND j.source_id = a.job_source_id
      WHERE a.job_source_id IS NOT NULL AND j.id IS NULL
    `).all()
    expect(orphanActivities).toEqual([])

    // Confirm the null-job case landed (not dropped silently).
    const breakRow = db.prepare(
      `SELECT * FROM job_activities WHERE source_id = 'a-0005'`
    ).get() as any
    expect(breakRow.job_source_id).toBeNull()
    expect(breakRow.activity_type).toBe('Break')
  })

  it('helper views reflect synced jobs', async () => {
    const fetchFn = createServiceM8Fetch(standardRoutes())
    let backfill: Promise<void> | undefined
    await runServiceM8Sync({
      db, apiKey: 'k', fetchFn,
      onBackfillStarted: (p) => { backfill = p }
    })
    await backfill!

    const quoted = db.prepare('SELECT source_id FROM quoted_jobs ORDER BY source_id').all() as any[]
    const active = db.prepare('SELECT source_id FROM active_jobs ORDER BY source_id').all() as any[]
    const completed = db.prepare('SELECT source_id FROM completed_jobs ORDER BY source_id').all() as any[]

    // Fixture shape: j-0001=Quote, j-0002=Work Order, j-0003=Completed,
    // j-0004=Unsuccessful, j-0005=On Hold. active_jobs today = Work Order
    // only (On Hold is deliberately excluded until we design a dedicated view).
    expect(quoted.map(r => r.source_id)).toEqual(['j-0001'])
    expect(active.map(r => r.source_id)).toEqual(['j-0002'])
    expect(completed.map(r => r.source_id)).toEqual(['j-0003'])
  })

  it('second run goes incremental: activities are awaited inline and sync_log records 4 entries', async () => {
    // First run — populate + detached backfill.
    const firstFetch = createServiceM8Fetch(standardRoutes())
    let backfill: Promise<void> | undefined
    await runServiceM8Sync({
      db, apiKey: 'k', fetchFn: firstFetch,
      onBackfillStarted: (p) => { backfill = p }
    })
    await backfill!

    // Confirm sync_log has a row per entity so the second run takes the
    // incremental branch.
    expect(getLastSuccessfulSync(db, 'servicem8', 'job_activities')).not.toBeNull()

    // Second run — all endpoints return empty pages to simulate "nothing
    // changed since last sync", but the pipeline must still run inline and
    // log a successful entry for every entity.
    const secondFetch = createServiceM8Fetch([
      { endpoint: 'company.json', body: [] },
      { endpoint: 'staff.json', body: [] },
      { endpoint: 'queue.json', body: [] },
      { endpoint: 'category.json', body: [] },
      { endpoint: 'job.json', body: [] },
      { endpoint: 'jobmaterial.json', body: [] },
      { endpoint: 'jobactivity.json', body: [] },
      { endpoint: 'invoice.json', body: [] },
      { endpoint: 'jobpayment.json', body: [] }
    ])

    const result = await runServiceM8Sync({ db, apiKey: 'k', fetchFn: secondFetch })
    expect(result.success).toBe(true)
    expect(result.activitiesRanInline).toBe(true)

    const logsPerEntity = db.prepare(
      `SELECT entity, COUNT(*) AS n FROM sync_log
       WHERE service = 'servicem8' AND status = 'success'
       GROUP BY entity`
    ).all() as { entity: string; n: number }[]
    const byEntity = Object.fromEntries(logsPerEntity.map(r => [r.entity, r.n]))
    // Each of the nine entities logged twice (once per run).
    expect(byEntity.clients).toBe(2)
    expect(byEntity.staff).toBe(2)
    expect(byEntity.queues).toBe(2)
    expect(byEntity.categories).toBe(2)
    expect(byEntity.jobs).toBe(2)
    expect(byEntity.job_materials).toBe(2)
    expect(byEntity.job_activities).toBe(2)
    expect(byEntity.invoices).toBe(2)
    expect(byEntity.payments).toBe(2)
  })
})
