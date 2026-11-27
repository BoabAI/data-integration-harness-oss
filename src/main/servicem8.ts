import type Database from 'better-sqlite3'
import { type SyncEntityConfig, syncEntity } from './sync'
import { getLastSuccessfulSync } from './db'
import { SERVICEM8_API_BASE } from './api-bases'

// ServiceM8 api_1.0 notes:
// - Auth via `X-API-Key` header (per-account API key from the ServiceM8 admin UI).
// - All list endpoints return a bare JSON array (no `results` wrapper).
// - Pagination is offset-based via `$top` (limit) + `$skip` (offset).
// - Incremental filtering uses OData-style `$filter=edit_date gt 'YYYY-MM-DD HH:MM:SS'`.
// - 429 rate limits include a `Retry-After` header in seconds.

function assembleAddress(raw: any): string | null {
  const parts = [
    raw.address,
    raw.city,
    raw.state,
    raw.post_code,
    raw.country
  ].filter((p) => p != null && String(p).trim() !== '')
  if (parts.length === 0) return null
  return parts.join(', ')
}

function formatServiceM8Timestamp(ts: string): string {
  // Convert ISO-ish timestamps from sync_log into ServiceM8's `YYYY-MM-DD HH:MM:SS`
  // and wrap in the OData `$filter` predicate.
  // `ts` comes in as e.g. `2026-04-17 08:00:00` (sqlite datetime) — we just pass
  // it through, but wrapped with the gt predicate.
  const trimmed = ts.replace('T', ' ').slice(0, 19)
  return `edit_date gt '${trimmed}'`
}

export function servicem8ClientsConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'clients',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/company.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'clients',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    // Skip soft-deleted companies at the API boundary — ServiceM8's DELETE
    // only flips `active` to 0 and the record continues to appear in list
    // responses indefinitely. Pulling them would pollute dashboards.
    alwaysOnFilter: 'active eq 1',
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        name: raw.name ?? 'Unknown',
        abn: raw.abn_number ?? null,
        email: raw.email ?? null,
        // Prefer mobile; fall back to phone. Either may be null.
        phone: raw.mobile ?? raw.phone ?? null,
        address: assembleAddress(raw),
        active: raw.active == null ? 1 : Number(raw.active),
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8JobsConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'jobs',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/job.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'jobs',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    // Skip soft-deleted jobs (see clients config for rationale).
    alwaysOnFilter: 'active eq 1',
    fieldMapper: (raw: any) => {
      const total = raw.total_invoice_amount
      return {
        sourceId: raw.uuid,
        data: {
          contact_source_id: raw.company_uuid ?? null,
          // job_number is the human-facing identifier; ServiceM8 exposes this
          // as generated_job_id. Mirror it into both columns so existing
          // `jobs.job_number` consumers keep working.
          job_number: raw.generated_job_id ?? null,
          generated_job_id: raw.generated_job_id ?? null,
          status: raw.status ?? null,
          total_price: total == null ? null : Number(total),
          date: raw.date ?? null,
          queue_uuid: raw.queue_uuid ?? null,
          category_uuid: raw.category_uuid ?? null,
          work_done_description: raw.work_done_description ?? null,
          payment_method: raw.payment_method ?? null,
          edit_date: raw.edit_date ?? null,
          extra_data: JSON.stringify(raw)
        }
      }
    },
    fetchFn
  }
}

export function servicem8JobMaterialsConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'job_materials',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/jobmaterial.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'job_materials',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        job_source_id: raw.job_uuid ?? null,
        name: raw.name ?? null,
        // ServiceM8 returns empty string for missing description; normalise to NULL
        description: raw.description === '' ? null : raw.description ?? null,
        quantity: raw.quantity == null ? null : Number(raw.quantity),
        cost: raw.cost == null ? null : Number(raw.cost),
        price: raw.price == null ? null : Number(raw.price),
        tax_rate: raw.tax_rate == null ? null : Number(raw.tax_rate),
        category: raw.category_uuid ?? null,
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8JobActivitiesConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'job_activities',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/jobactivity.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'job_activities',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        job_source_id: raw.job_uuid ?? null,
        staff_uuid: raw.staff_uuid ?? null,
        start_date: raw.start_date ?? null,
        end_date: raw.end_date ?? null,
        activity_was_scheduled: raw.activity_was_scheduled == null
          ? null
          : Number(raw.activity_was_scheduled),
        activity_type: raw.activity_type ?? null,
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8StaffConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'staff',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/staff.json`,
    headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
    pagination: {
      type: 'offset', pageSize: 100, limitParam: '$top', offsetParam: '$skip'
    },
    responseKey: '',
    table: 'staff',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    // Skip soft-deleted staff, including the "(API Key)" system records that
    // ServiceM8 auto-generates for each integration.
    alwaysOnFilter: 'active eq 1',
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        first_name: raw.first ?? null,
        last_name: raw.last ?? null,
        email: raw.email ?? null,
        phone: raw.mobile ?? raw.phone ?? null,
        // ServiceM8 roles are an enum (Owner / Manager / Technician / …).
        role: raw.security_role ?? raw.role ?? null,
        active: raw.active == null ? 1 : Number(raw.active),
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8QueuesConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'queues',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/queue.json`,
    headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
    pagination: {
      type: 'offset', pageSize: 100, limitParam: '$top', offsetParam: '$skip'
    },
    responseKey: '',
    table: 'queues',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        name: raw.name ?? null,
        active: raw.active == null ? 1 : Number(raw.active),
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8CategoriesConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'categories',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/category.json`,
    headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
    pagination: {
      type: 'offset', pageSize: 100, limitParam: '$top', offsetParam: '$skip'
    },
    responseKey: '',
    table: 'categories',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        name: raw.name ?? null,
        // ServiceM8 categories carry a display colour — surface it so UI
        // badges can match what the tenant sees in the SM8 admin app.
        colour: raw.colour ?? raw.color ?? null,
        active: raw.active == null ? 1 : Number(raw.active),
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8InvoicesConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'invoices',
    // ServiceM8 exposes invoice records at `invoice.json`. Each record is
    // one-to-one with its originating job (invoice.job_uuid), but the
    // invoice UUID (= what the ServiceM8 PDF carries, what Xero stamps into
    // its line items) is the stable source_id we key on.
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/invoice.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'invoices',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        // Match the shape the Xero sync populates so both rows live in the
        // same table; `source` distinguishes them.
        contact_source_id: raw.company_uuid ?? null,
        // ServiceM8 exposes the human-facing invoice # as either
        // `invoice_number` or the generated_job_id of the source job —
        // prefer the invoice_number when present.
        invoice_number: raw.invoice_number ?? raw.generated_job_id ?? null,
        type: 'ACCREC',
        status: raw.invoice_status ?? null,
        date: raw.invoice_date ?? raw.date ?? null,
        due_date: raw.due_date ?? null,
        total: raw.total_amount == null ? null : Number(raw.total_amount),
        amount_due: raw.amount_outstanding == null ? null : Number(raw.amount_outstanding),
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export function servicem8PaymentsConfig(
  apiKey: string,
  fetchFn?: typeof fetch
): SyncEntityConfig {
  return {
    service: 'servicem8',
    entity: 'payments',
    baseUrl: `${SERVICEM8_API_BASE}/api_1.0/jobpayment.json`,
    headers: {
      'X-API-Key': apiKey,
      Accept: 'application/json'
    },
    pagination: {
      type: 'offset',
      pageSize: 100,
      limitParam: '$top',
      offsetParam: '$skip'
    },
    responseKey: '',
    table: 'payments',
    incrementalSync: {
      type: 'query-param',
      paramName: '$filter',
      formatTimestamp: formatServiceM8Timestamp
    },
    fieldMapper: (raw: any) => ({
      sourceId: raw.uuid,
      data: {
        // SM8's payment record references the job it paid off; to line up
        // with `invoices.source_id` we mirror the invoice_uuid when present.
        // Many tenants wire payments via job_uuid only — fall back to that
        // so the relationship is recoverable even without an explicit
        // invoice link.
        invoice_source_id: raw.invoice_uuid ?? raw.job_uuid ?? null,
        amount: raw.amount == null ? null : Number(raw.amount),
        payment_date: raw.payment_date ?? raw.date ?? null,
        payment_method: raw.payment_method ?? null,
        notes: raw.notes ?? null,
        extra_data: JSON.stringify(raw)
      }
    }),
    fetchFn
  }
}

export type ProgressCallback = (
  service: string,
  entity: string,
  status: 'syncing' | 'done' | 'error'
) => void

export interface RunServiceM8SyncOptions {
  db: Database.Database
  apiKey: string
  fetchFn?: typeof fetch
  onProgress?: ProgressCallback
  /**
   * Hook the detached backfill Promise (first-run activities only). Lets callers
   * await completion in tests where the dispatch-and-return behaviour would
   * otherwise leak an unhandled Promise across test boundaries. Ignored on
   * subsequent runs.
   */
  onBackfillStarted?: (promise: Promise<void>) => void
}

export interface RunServiceM8SyncResult {
  success: boolean
  error?: string
  /** True when the job_activities sync ran inline (i.e. not first-run). */
  activitiesRanInline: boolean
}

/**
 * Run the full ServiceM8 sync pipeline: clients → jobs → materials → activities.
 *
 * On the FIRST run (no prior successful `servicem8.job_activities` entry in
 * `sync_log`) the activities sync is detached — this function resolves as soon
 * as clients+jobs+materials have finished, and activities continue in the
 * background. Subsequent runs await activities inline since the incremental
 * window is small.
 *
 * Per plan G3 B: unlimited activities but the initial backfill must not block
 * the IPC handler while potentially thousands of rows stream.
 */
export async function runServiceM8Sync(
  opts: RunServiceM8SyncOptions
): Promise<RunServiceM8SyncResult> {
  const { db, apiKey, fetchFn, onProgress, onBackfillStarted } = opts

  const runConfig = <T extends SyncEntityConfig>(cfg: T): T => {
    if (onProgress) cfg.onProgress = onProgress
    return cfg
  }

  try {
    // Order per plan §PR5.3: reference data first (staff/queues/categories
    // are tiny) so that by the time jobs land, the uuid columns they carry
    // already resolve to something. Clients comes first because the staff
    // endpoint occasionally lags — a failure there shouldn't block clients.
    await syncEntity(db, runConfig(servicem8ClientsConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8StaffConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8QueuesConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8CategoriesConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8JobsConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8JobMaterialsConfig(apiKey, fetchFn)))
    // Invoices + payments are small enough to run inline. Source-of-truth
    // conflict detection (PR 4b) happens in the IPC handler after this
    // function returns, so the sync pipeline itself stays mechanical.
    await syncEntity(db, runConfig(servicem8InvoicesConfig(apiKey, fetchFn)))
    await syncEntity(db, runConfig(servicem8PaymentsConfig(apiKey, fetchFn)))
  } catch (err: any) {
    return { success: false, error: err.message, activitiesRanInline: false }
  }

  // Activities: first-run backfill runs detached; incremental runs inline.
  const lastActivitiesSync = getLastSuccessfulSync(db, 'servicem8', 'job_activities')
  const activitiesConfig = runConfig(servicem8JobActivitiesConfig(apiKey, fetchFn))

  if (lastActivitiesSync) {
    try {
      await syncEntity(db, activitiesConfig)
      return { success: true, activitiesRanInline: true }
    } catch (err: any) {
      return { success: false, error: err.message, activitiesRanInline: true }
    }
  }

  console.log('[sync] servicem8.job_activities: first-run — detaching backfill so IPC stays responsive')
  const backfill = (async () => {
    try {
      await syncEntity(db, activitiesConfig)
      console.log('[sync] servicem8.job_activities: backfill complete')
    } catch (err: any) {
      console.error('[sync] servicem8.job_activities: backfill failed —', err.message)
    }
  })()
  onBackfillStarted?.(backfill)
  return { success: true, activitiesRanInline: false }
}
