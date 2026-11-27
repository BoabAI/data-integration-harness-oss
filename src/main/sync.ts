import type Database from 'better-sqlite3'
import { upsertRow, logSync, getLastSuccessfulSync } from './db'

export interface SyncEntityConfig {
  service: string
  entity: string
  baseUrl: string
  headers: Record<string, string>
  pagination: {
    type: 'page-number' | 'cursor' | 'offset'
    pageSize: number
    cursorPath?: string
    cursorHeader?: string
    // offset-only: URL query param names for limit/offset (ServiceM8 uses `$top`/`$skip`)
    limitParam?: string
    offsetParam?: string
  }
  /**
   * Key on the response body containing the array of records. Leave empty (`''`)
   * when the response body is itself a bare JSON array (ServiceM8's api_1.0).
   */
  responseKey: string
  fieldMapper: (raw: any) => { sourceId: string; data: Record<string, any> }
  table: string
  incrementalSync: {
    type: 'header' | 'query-param'
    paramName: string
    formatTimestamp: (ts: string) => string
  }
  /**
   * Optional predicate that is applied on every sync (full and incremental),
   * sharing the same query param as `incrementalSync.paramName`. When both are
   * present they're combined with ` and ` (OData syntax). ServiceM8 uses this
   * to filter out soft-deleted (`active eq 0`) records at the API boundary so
   * they never land in the local DB.
   */
  alwaysOnFilter?: string
  childMapper?: (raw: any, parentId: number) => { table: string; rows: Record<string, any>[] }
  onUnauthorized?: () => Promise<Record<string, string>>
  onProgress?: (service: string, entity: string, status: 'syncing' | 'done' | 'error') => void
  fetchFn?: typeof fetch
}

function getNestedValue(obj: any, path: string): any {
  return path.split('.').reduce((curr, key) => curr?.[key], obj)
}

export async function syncEntity(db: Database.Database, config: SyncEntityConfig): Promise<void> {
  const doFetch = config.fetchFn ?? fetch
  const lastSync = getLastSuccessfulSync(db, config.service, config.entity)
  const startMs = Date.now()
  let totalSynced = 0
  let pageCount = 0
  let page = 1
  let cursor: string | undefined
  let offset = 0

  const mode = lastSync ? `incremental (since ${lastSync})` : 'full (no prior sync)'
  console.log(`[sync] ${config.service}.${config.entity}: start — ${mode}`)

  config.onProgress?.(config.service, config.entity, 'syncing')

  try {
    while (true) {
      let url = config.baseUrl
      const params = new URLSearchParams()

      if (config.pagination.type === 'page-number') {
        params.set('page', String(page))
      } else if (config.pagination.type === 'offset') {
        const limitParam = config.pagination.limitParam ?? '$top'
        const offsetParam = config.pagination.offsetParam ?? '$skip'
        params.set(limitParam, String(config.pagination.pageSize))
        params.set(offsetParam, String(offset))
      } else if (cursor) {
        params.set('after', cursor)
      }

      if (config.incrementalSync.type === 'query-param') {
        const predicates: string[] = []
        if (config.alwaysOnFilter) predicates.push(config.alwaysOnFilter)
        if (lastSync) predicates.push(config.incrementalSync.formatTimestamp(lastSync))
        if (predicates.length > 0) {
          params.set(config.incrementalSync.paramName, predicates.join(' and '))
        }
      }

      const qs = params.toString()
      if (qs) url += (url.includes('?') ? '&' : '?') + qs

      const headers = { ...config.headers }
      if (lastSync && config.incrementalSync.type === 'header') {
        headers[config.incrementalSync.paramName] = config.incrementalSync.formatTimestamp(lastSync)
      }

      pageCount++
      console.log(`[sync] ${config.service}.${config.entity}: fetching page ${pageCount} → ${url}`)

      let response = await doFetch(url, { headers })

      // 429 rate limit: honour Retry-After (seconds) and retry, up to 5 times.
      let rateLimitRetries = 0
      while (response.status === 429 && rateLimitRetries < 5) {
        const retryAfterRaw = response.headers.get('Retry-After') ?? '1'
        const retryAfterMs = Math.max(1, parseInt(retryAfterRaw, 10) || 1) * 1000
        console.warn(
          `[sync] ${config.service}.${config.entity}: 429 rate-limited, sleeping ${retryAfterMs}ms ` +
          `(retry ${rateLimitRetries + 1}/5)`
        )
        await new Promise(r => setTimeout(r, retryAfterMs))
        rateLimitRetries++
        response = await doFetch(url, { headers })
      }

      if (response.status === 401 && config.onUnauthorized) {
        const freshHeaders = await config.onUnauthorized()
        Object.assign(config.headers, freshHeaders)
        const retryHeaders = { ...config.headers }
        if (lastSync && config.incrementalSync.type === 'header') {
          retryHeaders[config.incrementalSync.paramName] = config.incrementalSync.formatTimestamp(lastSync)
        }
        response = await doFetch(url, { headers: retryHeaders })
      }

      if (!response.ok) {
        throw new Error(`API error: ${response.status} ${response.statusText}`)
      }

      const body = await response.json()
      // An empty responseKey means the body itself is the array (ServiceM8's api_1.0 pattern).
      const records = config.responseKey === ''
        ? (Array.isArray(body) ? body : [])
        : (body[config.responseKey] ?? [])

      console.log(`[sync] ${config.service}.${config.entity}: page ${pageCount} returned ${records.length} records`)

      for (const raw of records) {
        const { sourceId, data } = config.fieldMapper(raw)
        const parentId = upsertRow(db, config.table, config.service, sourceId, data)

        if (config.childMapper) {
          const { table: childTable, rows } = config.childMapper(raw, parentId)
          db.prepare(`DELETE FROM ${childTable} WHERE ${config.table.slice(0, -1)}_id = ?`).run(parentId)
          for (const row of rows) {
            const cols = Object.keys(row)
            const placeholders = cols.map(() => '?').join(', ')
            db.prepare(`INSERT INTO ${childTable} (${cols.join(', ')}) VALUES (${placeholders})`)
              .run(...Object.values(row))
          }
        }
      }

      totalSynced += records.length

      if (config.pagination.type === 'page-number') {
        if (records.length < config.pagination.pageSize) break
        page++
      } else if (config.pagination.type === 'offset') {
        if (records.length < config.pagination.pageSize) break
        offset += config.pagination.pageSize
      } else {
        const nextCursor = config.pagination.cursorHeader
          ? response.headers.get(config.pagination.cursorHeader)
          : config.pagination.cursorPath
            ? getNestedValue(body, config.pagination.cursorPath)
            : null

        if (!nextCursor) break
        cursor = nextCursor
      }

      await new Promise(r => setTimeout(r, 1000))
    }

    const elapsedMs = Date.now() - startMs
    console.log(
      `[sync] ${config.service}.${config.entity}: done — ${totalSynced} records across ${pageCount} page(s) in ${elapsedMs}ms ` +
      `(${lastSync ? `incremental, note: records returned include unchanged rows if the API ignored the incremental filter` : 'full'})`
    )
    logSync(db, config.service, config.entity, 'success', totalSynced)
    config.onProgress?.(config.service, config.entity, 'done')
  } catch (err: any) {
    const elapsedMs = Date.now() - startMs
    console.error(`[sync] ${config.service}.${config.entity}: error after ${elapsedMs}ms — ${err.message}`)
    logSync(db, config.service, config.entity, 'error', totalSynced, err.message)
    config.onProgress?.(config.service, config.entity, 'error')
    throw err
  }
}
