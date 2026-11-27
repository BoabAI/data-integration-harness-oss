import { describe, it, expect, beforeEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import { syncEntity } from '../../src/main/sync'
import {
  servicem8ClientsConfig,
  servicem8JobsConfig,
  servicem8JobMaterialsConfig,
  servicem8JobActivitiesConfig,
  servicem8InvoicesConfig,
  servicem8PaymentsConfig,
  servicem8StaffConfig,
  servicem8QueuesConfig,
  servicem8CategoriesConfig,
  runServiceM8Sync
} from '../../src/main/servicem8'
import { logSync } from '../../src/main/db'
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

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

// ServiceM8 `company.json` endpoint returns a bare JSON array (no wrapper object)
// and paginates using `$top` (limit) + `$skip` (offset). These tests pin that
// contract before we implement the config.

function createFixtureFetch(
  routes: Array<{
    match: (url: string, init?: RequestInit) => boolean
    status: number
    body?: any
    headers?: Record<string, string>
  }>
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    for (const r of routes) {
      if (r.match(url, init)) {
        return new Response(r.body === undefined ? '' : JSON.stringify(r.body), {
          status: r.status,
          headers: { 'Content-Type': 'application/json', ...(r.headers ?? {}) }
        })
      }
    }
    return new Response('Not matched: ' + url, { status: 404 })
  }
}

describe('servicem8ClientsConfig', () => {
  it('maps ServiceM8 fields into the clients table', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: clientsPage1 },
      { match: (u) => u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8ClientsConfig('test-api-key', fetchFn))

    const rows = db.prepare('SELECT * FROM clients ORDER BY source_id').all() as any[]
    expect(rows).toHaveLength(3)

    const marina = rows.find(r => r.source_id === 'c1-abcd-0001')
    expect(marina.source).toBe('servicem8')
    expect(marina.name).toBe('Marina Bay Boats')
    expect(marina.abn).toBe('11223344556')
    expect(marina.email).toBe('ops@marinabay.example')
    // `mobile` preferred over `phone` (mobile is how ServiceM8 primarily identifies staff-facing numbers)
    expect(marina.phone).toBe('0312345678')
    // address is assembled from street + city + state + postcode + country
    expect(marina.address).toContain('12 Pier Rd')
    expect(marina.address).toContain('Melbourne')
    expect(marina.address).toContain('VIC')
    expect(marina.address).toContain('3000')
    expect(marina.active).toBe(1)
  })

  it('tolerates null ABN, null email, and inactive clients', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: clientsPage1 },
      { match: (u) => u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8ClientsConfig('test-api-key', fetchFn))

    const northside = db.prepare("SELECT * FROM clients WHERE source_id = 'c1-abcd-0002'").get() as any
    expect(northside.abn).toBeNull()
    expect(northside.email).toBe('hello@northsideplumb.example')
    expect(northside.phone).toBeNull()
    // Empty address parts should collapse to NULL, not an empty string
    expect(northside.address).toBeNull()

    const old = db.prepare("SELECT * FROM clients WHERE source_id = 'c1-abcd-0003'").get() as any
    expect(old.active).toBe(0)
    expect(old.abn).toBeNull()
    expect(old.email).toBeNull()
  })

  it('paginates using $top and $skip', async () => {
    const seenUrls: string[] = []
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      seenUrls.push(url)
      if (url.includes('%24skip=0')) {
        return new Response(JSON.stringify(clientsPage1), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url.includes('%24skip=3')) {
        // Page 2: fewer rows than pageSize → pagination stops after this
        return new Response(JSON.stringify(clientsPage2), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    // pageSize=3 forces a page-2 request after the 3-record page-1 fixture
    const config = servicem8ClientsConfig('test-api-key', fetchFn)
    config.pagination.pageSize = 3
    await syncEntity(db, config)

    expect(seenUrls[0]).toMatch(/%24top=3/)
    expect(seenUrls[0]).toMatch(/%24skip=0/)
    expect(seenUrls[1]).toMatch(/%24skip=3/)

    const count = db.prepare('SELECT COUNT(*) as n FROM clients').get() as any
    expect(count.n).toBe(4)
  }, 10000)

  it('marks sync_log as error on 401', async () => {
    const fetchFn = createFixtureFetch([
      { match: () => true, status: 401, body: { error: 'unauthorized' } }
    ])

    await expect(
      syncEntity(db, servicem8ClientsConfig('bad-key', fetchFn))
    ).rejects.toThrow(/401/)

    const log = db.prepare("SELECT * FROM sync_log WHERE service='servicem8' AND entity='clients'").get() as any
    expect(log.status).toBe('error')
    expect(log.error_message).toMatch(/401/)
  })

  it('backs off per Retry-After on 429, then succeeds', async () => {
    let calls = 0
    const fetchFn: typeof fetch = async (input) => {
      calls++
      if (calls === 1) {
        return new Response('{"error":"rate limited"}', {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '1' }
        })
      }
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('%24skip=0')) {
        return new Response(JSON.stringify(clientsPage1), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response('[]', {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const startMs = Date.now()
    await syncEntity(db, servicem8ClientsConfig('test-api-key', fetchFn))
    const elapsed = Date.now() - startMs

    expect(calls).toBeGreaterThanOrEqual(2)
    // Retry-After was 1 second — verify we waited at least most of it
    expect(elapsed).toBeGreaterThanOrEqual(900)

    const rows = db.prepare('SELECT COUNT(*) as n FROM clients').get() as any
    expect(rows.n).toBe(3)
  }, 10000)
})

describe('servicem8JobsConfig', () => {
  it('maps jobs and sets contact_source_id from company_uuid', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: jobsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobsConfig('test-api-key', fetchFn))

    const rows = db.prepare("SELECT * FROM jobs WHERE source = 'servicem8' ORDER BY source_id").all() as any[]
    expect(rows).toHaveLength(5)

    const quote = rows.find(r => r.source_id === 'j-0001')
    expect(quote.status).toBe('Quote')
    expect(quote.contact_source_id).toBe('c1-abcd-0001')
    expect(quote.job_number).toBe('1001')
    expect(quote.generated_job_id).toBe('1001')
    expect(quote.total_price).toBe(450)
    expect(quote.queue_uuid).toBe('q-intake')
    expect(quote.category_uuid).toBe('cat-plumb')

    const unsuccessful = rows.find(r => r.source_id === 'j-0004')
    // null total_invoice_amount tolerated → null total_price
    expect(unsuccessful.total_price).toBeNull()
  })

  it('jobs land in the correct helper view by status', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: jobsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobsConfig('test-api-key', fetchFn))

    const quoted = db.prepare("SELECT source_id FROM quoted_jobs").all() as { source_id: string }[]
    expect(quoted.map(r => r.source_id)).toEqual(['j-0001'])

    const active = db.prepare("SELECT source_id FROM active_jobs").all() as { source_id: string }[]
    expect(active.map(r => r.source_id)).toEqual(['j-0002'])

    const completed = db.prepare("SELECT source_id FROM completed_jobs").all() as { source_id: string }[]
    expect(completed.map(r => r.source_id)).toEqual(['j-0003'])

    // Unsuccessful / On Hold should not appear in any of the three views
    const all = [...quoted, ...active, ...completed].map(r => r.source_id)
    expect(all).not.toContain('j-0004')
    expect(all).not.toContain('j-0005')
  })
})

describe('servicem8JobMaterialsConfig', () => {
  it('maps materials and sets job_source_id from job_uuid', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: materialsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobMaterialsConfig('test-api-key', fetchFn))

    const rows = db.prepare("SELECT * FROM job_materials WHERE source = 'servicem8' ORDER BY source_id").all() as any[]
    expect(rows).toHaveLength(6)

    const m = rows.find(r => r.source_id === 'm-0001')
    expect(m.job_source_id).toBe('j-0001')
    expect(m.name).toBe('Brass gate valve 20mm')
    expect(m.description).toBe('Reliance brass gate valve, 20mm')
    expect(m.quantity).toBe(1)
    expect(m.cost).toBe(35)
    expect(m.price).toBe(85)
    expect(m.tax_rate).toBeCloseTo(0.10)
    expect(m.category).toBe('cat-plumb')
  })

  it('tolerates null cost, null tax_rate, and null category', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: materialsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobMaterialsConfig('test-api-key', fetchFn))

    const hireItem = db.prepare("SELECT * FROM job_materials WHERE source_id = 'm-0004'").get() as any
    expect(hireItem.tax_rate).toBeNull()
    expect(hireItem.category).toBeNull()
    expect(hireItem.description).toBeNull()

    const labelling = db.prepare("SELECT * FROM job_materials WHERE source_id = 'm-0006'").get() as any
    expect(labelling.cost).toBeNull()
  })

  it('materials are joinable to jobs via job_source_id', async () => {
    const jobsFetch = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: jobsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobsConfig('test-api-key', jobsFetch))

    const matsFetch = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: materialsFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobMaterialsConfig('test-api-key', matsFetch))

    const joined = db.prepare(`
      SELECT j.job_number, COUNT(m.id) AS material_count
      FROM jobs j
      LEFT JOIN job_materials m
        ON m.source = j.source AND m.job_source_id = j.source_id
      WHERE j.source = 'servicem8'
      GROUP BY j.id
      ORDER BY j.source_id
    `).all() as { job_number: string; material_count: number }[]

    // Jobs 0001 and 0002 have 2 materials each; 0003 has 2; 0004/0005 have none.
    expect(joined.find(r => r.job_number === '1001')?.material_count).toBe(2)
    expect(joined.find(r => r.job_number === '1002')?.material_count).toBe(2)
    expect(joined.find(r => r.job_number === '1003')?.material_count).toBe(2)
    expect(joined.find(r => r.job_number === '1004')?.material_count).toBe(0)
    expect(joined.find(r => r.job_number === '1005')?.material_count).toBe(0)
  })
})

describe('servicem8JobActivitiesConfig', () => {
  it('maps activities and sets job_source_id + staff_uuid from their ServiceM8 UUIDs', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: activitiesFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobActivitiesConfig('test-api-key', fetchFn))

    const rows = db.prepare("SELECT * FROM job_activities WHERE source = 'servicem8' ORDER BY source_id").all() as any[]
    expect(rows).toHaveLength(5)

    const siteVisit = rows.find(r => r.source_id === 'a-0001')
    expect(siteVisit.job_source_id).toBe('j-0001')
    expect(siteVisit.staff_uuid).toBe('s-alice')
    expect(siteVisit.start_date).toBe('2026-04-10 08:30:00')
    expect(siteVisit.end_date).toBe('2026-04-10 09:15:00')
    expect(siteVisit.activity_was_scheduled).toBe(1)
    expect(siteVisit.activity_type).toBe('SiteVisit')
  })

  it('tolerates null job_uuid and null end_date', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('%24skip=0'), status: 200, body: activitiesFixture },
      { match: () => true, status: 200, body: [] }
    ])
    await syncEntity(db, servicem8JobActivitiesConfig('test-api-key', fetchFn))

    const brk = db.prepare("SELECT * FROM job_activities WHERE source_id = 'a-0005'").get() as any
    expect(brk.job_source_id).toBeNull()
    expect(brk.end_date).toBeNull()
    expect(brk.activity_type).toBe('Break')
  })

  it('handles high-volume pagination (500 activities across 5 pages)', async () => {
    const makeRow = (i: number) => ({
      uuid: `a-${String(i).padStart(4, '0')}`,
      job_uuid: `j-${String(Math.floor(i / 10)).padStart(4, '0')}`,
      staff_uuid: i % 2 === 0 ? 's-alice' : 's-bob',
      start_date: '2026-04-01 09:00:00',
      end_date: '2026-04-01 10:00:00',
      activity_was_scheduled: 1,
      activity_type: 'SiteVisit',
      edit_date: '2026-04-01 10:00:05'
    })
    const allRows = Array.from({ length: 500 }, (_, i) => makeRow(i))
    // Slice into pages of 100 — matches default pageSize
    const pages = new Map<number, any[]>()
    for (let skip = 0; skip < 500; skip += 100) {
      pages.set(skip, allRows.slice(skip, skip + 100))
    }
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      const match = url.match(/%24skip=(\d+)/)
      const skip = match ? parseInt(match[1], 10) : 0
      const body = pages.get(skip) ?? []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    await syncEntity(db, servicem8JobActivitiesConfig('test-api-key', fetchFn))

    const count = db.prepare('SELECT COUNT(*) as n FROM job_activities').get() as any
    expect(count.n).toBe(500)
  }, 15000)
})

describe('runServiceM8Sync — first-run vs incremental', () => {
  // Small helper: build a fetchFn that routes by URL path.
  function buildPipelineFetch(options: {
    activitiesDelayMs?: number
  } = {}): typeof fetch {
    return async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/company.json')) {
        const body = url.includes('%24skip=0') ? clientsPage1 : []
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/job.json')) {
        const body = url.includes('%24skip=0') ? jobsFixture : []
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/jobmaterial.json')) {
        const body = url.includes('%24skip=0') ? materialsFixture : []
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/jobactivity.json')) {
        if (options.activitiesDelayMs) {
          await new Promise(r => setTimeout(r, options.activitiesDelayMs))
        }
        const body = url.includes('%24skip=0') ? activitiesFixture : []
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
  }

  it('first-run: returns before activities backfill finishes; activities populate after', async () => {
    const ACTIVITIES_DELAY_MS = 500
    const fetchFn = buildPipelineFetch({ activitiesDelayMs: ACTIVITIES_DELAY_MS })

    let backfillPromise: Promise<void> | undefined
    const start = Date.now()
    const result = await runServiceM8Sync({
      db,
      apiKey: 'key',
      fetchFn,
      onBackfillStarted: (p) => { backfillPromise = p }
    })
    const elapsed = Date.now() - start

    expect(result.success).toBe(true)
    expect(result.activitiesRanInline).toBe(false)
    // Activities take ≥500ms; the pipeline must return well before that.
    expect(elapsed).toBeLessThan(ACTIVITIES_DELAY_MS)
    expect(backfillPromise).toBeDefined()

    // Before backfill finishes, activities table is empty.
    const preCount = db.prepare('SELECT COUNT(*) as n FROM job_activities').get() as any
    expect(preCount.n).toBe(0)

    // Once backfill resolves, activities are populated.
    await backfillPromise
    const postCount = db.prepare('SELECT COUNT(*) as n FROM job_activities').get() as any
    expect(postCount.n).toBe(5)
  }, 10000)

  it('subsequent run: activities sync inline (blocks until done)', async () => {
    // Prime sync_log with a prior successful activities entry → not first-run.
    logSync(db, 'servicem8', 'job_activities', 'success', 5)

    const ACTIVITIES_DELAY_MS = 200
    const fetchFn = buildPipelineFetch({ activitiesDelayMs: ACTIVITIES_DELAY_MS })

    const start = Date.now()
    const result = await runServiceM8Sync({ db, apiKey: 'key', fetchFn })
    const elapsed = Date.now() - start

    expect(result.success).toBe(true)
    expect(result.activitiesRanInline).toBe(true)
    // Inline means we waited for the activities call — at least the delay.
    expect(elapsed).toBeGreaterThanOrEqual(ACTIVITIES_DELAY_MS)

    // Activities are populated immediately on return.
    const count = db.prepare('SELECT COUNT(*) as n FROM job_activities').get() as any
    expect(count.n).toBe(5)
  }, 10000)

  it('propagates a clients failure without touching jobs / materials / activities', async () => {
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/company.json')) {
        return new Response('{"error":"unauthorized"}', {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      throw new Error(`Unexpected request: ${url}`)
    }

    const result = await runServiceM8Sync({ db, apiKey: 'bad', fetchFn })
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/401/)
    expect(result.activitiesRanInline).toBe(false)

    // Downstream tables must be untouched.
    expect((db.prepare('SELECT COUNT(*) as n FROM jobs').get() as any).n).toBe(0)
    expect((db.prepare('SELECT COUNT(*) as n FROM job_materials').get() as any).n).toBe(0)
    expect((db.prepare('SELECT COUNT(*) as n FROM job_activities').get() as any).n).toBe(0)
  })
})

describe('servicem8InvoicesConfig', () => {
  it('maps ServiceM8 invoice fields into the invoices table with source=servicem8', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=0'), status: 200, body: invoicesFixture },
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8InvoicesConfig('k', fetchFn))

    const rows = db.prepare(`SELECT * FROM invoices WHERE source = 'servicem8' ORDER BY source_id`).all() as any[]
    expect(rows).toHaveLength(3)

    const first = rows[0]
    expect(first.source_id).toBe('i-0001')
    expect(first.invoice_number).toBe('INV-1002')
    expect(first.contact_source_id).toBe('c1-abcd-0001')
    expect(first.status).toBe('Sent')
    expect(first.date).toBe('2026-04-13')
    expect(first.due_date).toBe('2026-05-13')
    expect(first.total).toBe(1250.50)
    expect(first.amount_due).toBe(1250.50)
    expect(first.type).toBe('ACCREC')
  })

  it('tolerates null invoice_number, null dates, null totals (draft invoices)', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=0'), status: 200, body: invoicesFixture },
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8InvoicesConfig('k', fetchFn))

    const draft = db.prepare(`SELECT * FROM invoices WHERE source_id = 'i-0003'`).get() as any
    expect(draft.invoice_number).toBeNull()
    expect(draft.date).toBeNull()
    expect(draft.due_date).toBeNull()
    expect(draft.total).toBeNull()
    expect(draft.amount_due).toBeNull()
    expect(draft.status).toBe('Draft')
  })

  it('does not clash with Xero invoices sharing the same source_id', async () => {
    // Xero invoice with the same id as one of the SM8 invoices — both must
    // coexist because source differs (UNIQUE is on (source, source_id)).
    db.prepare(`
      INSERT INTO invoices (source, source_id, invoice_number, status, total)
      VALUES ('xero', 'i-0001', 'XERO-1', 'AUTHORISED', 999)
    `).run()

    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=0'), status: 200, body: invoicesFixture },
      { match: (u) => u.includes('invoice.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8InvoicesConfig('k', fetchFn))

    const rows = db.prepare(`SELECT source, invoice_number FROM invoices WHERE source_id = 'i-0001' ORDER BY source`).all() as any[]
    expect(rows).toEqual([
      { source: 'servicem8', invoice_number: 'INV-1002' },
      { source: 'xero', invoice_number: 'XERO-1' }
    ])
  })
})

describe('servicem8PaymentsConfig', () => {
  it('maps ServiceM8 payments into the payments table, linking via invoice_uuid', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=0'), status: 200, body: paymentsFixture },
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8PaymentsConfig('k', fetchFn))

    const rows = db.prepare('SELECT * FROM payments ORDER BY source_id').all() as any[]
    expect(rows).toHaveLength(3)

    const paid = rows[0]
    expect(paid.source_id).toBe('p-0001')
    expect(paid.source).toBe('servicem8')
    expect(paid.invoice_source_id).toBe('i-0002')
    expect(paid.amount).toBe(880.00)
    expect(paid.payment_date).toBe('2026-03-25')
    expect(paid.payment_method).toBe('EFT')
    expect(paid.notes).toBe('Paid in full')
  })

  it('falls back to job_uuid when invoice_uuid is missing', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=0'), status: 200, body: paymentsFixture },
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8PaymentsConfig('k', fetchFn))

    const orphan = db.prepare(`SELECT invoice_source_id FROM payments WHERE source_id = 'p-0002'`).get() as any
    // Fixture has invoice_uuid=null + job_uuid=j-0002 → fallback kicks in.
    expect(orphan.invoice_source_id).toBe('j-0002')
  })

  it('tolerates null amount / date / method rows without crashing', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=0'), status: 200, body: paymentsFixture },
      { match: (u) => u.includes('jobpayment.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8PaymentsConfig('k', fetchFn))

    const weird = db.prepare(`SELECT * FROM payments WHERE source_id = 'p-0003'`).get() as any
    expect(weird.amount).toBeNull()
    expect(weird.payment_date).toBeNull()
    expect(weird.payment_method).toBeNull()
    expect(weird.notes).toBeNull()
  })
})

describe('servicem8StaffConfig', () => {
  it('maps ServiceM8 staff records into the staff table', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=0'), status: 200, body: staffFixture },
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8StaffConfig('k', fetchFn))

    const alice = db.prepare(`SELECT * FROM staff WHERE source_id = 's-alice'`).get() as any
    expect(alice.source).toBe('servicem8')
    expect(alice.first_name).toBe('Alice')
    expect(alice.last_name).toBe('Turner')
    expect(alice.phone).toBe('0311111111')  // mobile preferred
    expect(alice.role).toBe('Technician')
    expect(alice.active).toBe(1)
  })

  it('falls back from mobile to phone when mobile is null', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=0'), status: 200, body: staffFixture },
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8StaffConfig('k', fetchFn))

    const bob = db.prepare(`SELECT phone FROM staff WHERE source_id = 's-bob'`).get() as any
    expect(bob.phone).toBe('0399999999')
  })

  it('records inactive staff with active=0', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=0'), status: 200, body: staffFixture },
      { match: (u) => u.includes('staff.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8StaffConfig('k', fetchFn))

    const ghost = db.prepare(`SELECT active FROM staff WHERE source_id = 's-ghost'`).get() as any
    expect(ghost.active).toBe(0)
  })
})

describe('servicem8QueuesConfig', () => {
  it('maps queues with name + active flag', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('queue.json') && u.includes('%24skip=0'), status: 200, body: queuesFixture },
      { match: (u) => u.includes('queue.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8QueuesConfig('k', fetchFn))

    const rows = db.prepare('SELECT source_id, name, active FROM queues ORDER BY source_id').all() as any[]
    expect(rows).toEqual([
      { source_id: 'q-archive',  name: 'Archived',  active: 0 },
      { source_id: 'q-dispatch', name: 'Dispatch',  active: 1 },
      { source_id: 'q-intake',   name: 'Intake',    active: 1 }
    ])
  })

  it('resolves a job.queue_uuid to a queue name via join', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('queue.json') && u.includes('%24skip=0'), status: 200, body: queuesFixture },
      { match: (u) => u.includes('queue.json') && u.includes('%24skip=100'), status: 200, body: [] },
      { match: (u) => u.includes('job.json') && u.includes('%24skip=0'), status: 200, body: jobsFixture },
      { match: (u) => u.includes('job.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8QueuesConfig('k', fetchFn))
    await syncEntity(db, servicem8JobsConfig('k', fetchFn))

    const row = db.prepare(`
      SELECT j.source_id AS job_id, q.name AS queue_name
      FROM jobs j JOIN queues q ON q.source = 'servicem8' AND q.source_id = j.queue_uuid
      WHERE j.source_id = 'j-0002'
    `).get() as any
    expect(row.queue_name).toBe('Dispatch')
  })
})

describe('servicem8CategoriesConfig', () => {
  it('accepts both UK and US colour spellings from the API', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('category.json') && u.includes('%24skip=0'), status: 200, body: categoriesFixture },
      { match: (u) => u.includes('category.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8CategoriesConfig('k', fetchFn))

    const plumb = db.prepare(`SELECT colour FROM categories WHERE source_id = 'cat-plumb'`).get() as any
    const elec  = db.prepare(`SELECT colour FROM categories WHERE source_id = 'cat-elec'`).get() as any
    expect(plumb.colour).toBe('#3498db')  // UK spelling in source
    expect(elec.colour).toBe('#e74c3c')   // US 'color' in source — still lands
  })

  it('tolerates null name + null colour rows', async () => {
    const fetchFn = createFixtureFetch([
      { match: (u) => u.includes('category.json') && u.includes('%24skip=0'), status: 200, body: categoriesFixture },
      { match: (u) => u.includes('category.json') && u.includes('%24skip=100'), status: 200, body: [] }
    ])
    await syncEntity(db, servicem8CategoriesConfig('k', fetchFn))

    const none = db.prepare(`SELECT * FROM categories WHERE source_id = 'cat-none'`).get() as any
    expect(none.name).toBeNull()
    expect(none.colour).toBeNull()
  })
})

// ServiceM8's DELETE endpoint is a soft-delete: the record stays in list
// responses with `active=0` forever. Without an API-level filter, stale
// archived records leak into the local DB and pollute dashboards. We scope
// the filter to the entities where we've observed pollution (clients, jobs,
// staff) — other SM8 entities can be extended the same way as need arises.
describe('ServiceM8 sync — filters out soft-deleted records', () => {
  function seenUrlsFetch(body: any[]): { fetchFn: typeof fetch; urls: string[] } {
    const urls: string[] = []
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      urls.push(url)
      const page1 = url.includes('%24skip=0')
      return new Response(JSON.stringify(page1 ? body : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    return { fetchFn, urls }
  }

  it('clients: first-run URL carries $filter=active eq 1', async () => {
    const { fetchFn, urls } = seenUrlsFetch([])
    await syncEntity(db, servicem8ClientsConfig('k', fetchFn))
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).toContain("$filter=active eq 1")
  })

  it('jobs: first-run URL carries $filter=active eq 1', async () => {
    const { fetchFn, urls } = seenUrlsFetch([])
    await syncEntity(db, servicem8JobsConfig('k', fetchFn))
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).toContain("$filter=active eq 1")
  })

  it('staff: first-run URL carries $filter=active eq 1', async () => {
    const { fetchFn, urls } = seenUrlsFetch([])
    await syncEntity(db, servicem8StaffConfig('k', fetchFn))
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).toContain("$filter=active eq 1")
  })

  it('combines active filter with incremental edit_date via "and"', async () => {
    logSync(db, 'servicem8', 'clients', 'success', 0)
    const { fetchFn, urls } = seenUrlsFetch([])
    await syncEntity(db, servicem8ClientsConfig('k', fetchFn))
    const decoded = decodeURIComponent(urls[0]).replace(/\+/g, ' ')
    expect(decoded).toContain('active eq 1 and edit_date gt ')
    // Exactly one $filter param — not two, which would violate OData.
    const matches = decoded.match(/\$filter=/g) ?? []
    expect(matches).toHaveLength(1)
  })

  it('categories config has no alwaysOnFilter — only baseline behaviour changes', async () => {
    // Regression guard: entities we deliberately left untouched must still
    // omit the $filter param on a first-run (no prior sync logged).
    const { fetchFn, urls } = seenUrlsFetch([])
    await syncEntity(db, servicem8CategoriesConfig('k', fetchFn))
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).not.toContain('$filter=')
  })
})
