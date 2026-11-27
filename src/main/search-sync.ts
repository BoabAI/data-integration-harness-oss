// HubSpot-style incremental sync using the CRM Search API.
//
// The list endpoints (GET /crm/v3/objects/{type}) don't support real
// incremental filtering — the `filter` query param is silently ignored, so
// every sync ends up re-fetching the entire dataset.
//
// HubSpot's recommended solution is the Search API (POST /objects/{type}/search)
// with a GT filter on the last-modified property. Different shape from Xero's
// If-Modified-Since header, so we keep a separate runner rather than cramming
// both into one config.
//
// Gotchas baked in here:
// - Property name differs per object: contacts use `lastmodifieddate`, companies
//   and deals use `hs_lastmodifieddate`. The config carries the right one.
// - Timestamp is Unix ms (string), not ISO. sync_log.completed_at is a UTC
//   string like "2026-04-16 12:34:56" — we append "Z" and parse.
// - Sort ASC by the date property. Search is capped at 10k results per query;
//   if we ever hit that, the caller can advance the cursor by the last record's
//   timestamp. Not implemented yet — our datasets are tiny.
// - Rate limit: 5 req/s on search endpoints. 1s sleep between pages stays well
//   under.

import type Database from 'better-sqlite3'
import { upsertRow, logSync, getLastSuccessfulSync } from './db'

export interface SearchEntityConfig {
  service: string
  entity: string
  searchUrl: string // e.g. 'https://api.hubapi.com/crm/v3/objects/companies/search'
  headers: Record<string, string>
  pageSize: number
  responseKey: string // typically 'results'
  lastModifiedProperty: string // 'hs_lastmodifieddate' or 'lastmodifieddate'
  properties: string[] // which properties to request
  fieldMapper: (raw: any) => { sourceId: string; data: Record<string, any> }
  table: string
  onProgress?: (service: string, entity: string, status: 'syncing' | 'done' | 'error') => void
  fetchFn?: typeof fetch
}

function lastSyncToUnixMs(lastSync: string): number {
  // db.ts stores completed_at as UTC 'YYYY-MM-DD HH:MM:SS'. Append Z so
  // Date.parse treats it as UTC rather than local time.
  return Date.parse(lastSync + 'Z')
}

export async function searchEntity(db: Database.Database, config: SearchEntityConfig): Promise<void> {
  const doFetch = config.fetchFn ?? fetch
  const lastSync = getLastSuccessfulSync(db, config.service, config.entity)
  const startMs = Date.now()
  let totalSynced = 0
  let pageCount = 0
  let after: string | undefined

  const mode = lastSync ? `incremental (since ${lastSync})` : 'full (no prior sync)'
  console.log(`[sync] ${config.service}.${config.entity}: start — ${mode} (search API)`)

  config.onProgress?.(config.service, config.entity, 'syncing')

  try {
    while (true) {
      const body: Record<string, any> = {
        limit: config.pageSize,
        properties: config.properties,
        sorts: [{ propertyName: config.lastModifiedProperty, direction: 'ASCENDING' }]
      }

      if (lastSync) {
        const sinceMs = lastSyncToUnixMs(lastSync)
        body.filterGroups = [{
          filters: [{
            propertyName: config.lastModifiedProperty,
            operator: 'GT',
            value: String(sinceMs)
          }]
        }]
      }

      if (after) body.after = after

      pageCount++
      console.log(
        `[sync] ${config.service}.${config.entity}: search page ${pageCount} → POST ${config.searchUrl}` +
        (lastSync ? ` (since ${lastSync})` : '') +
        (after ? ` (after=${after})` : '')
      )

      const response = await doFetch(config.searchUrl, {
        method: 'POST',
        headers: config.headers,
        body: JSON.stringify(body)
      })

      if (!response.ok) {
        throw new Error(`API error: ${response.status} ${response.statusText}`)
      }

      const json = await response.json()
      const records = json[config.responseKey] ?? []

      console.log(`[sync] ${config.service}.${config.entity}: page ${pageCount} returned ${records.length} records`)

      for (const raw of records) {
        const { sourceId, data } = config.fieldMapper(raw)
        upsertRow(db, config.table, config.service, sourceId, data)
      }

      totalSynced += records.length

      const nextAfter = json.paging?.next?.after
      if (!nextAfter) break
      after = nextAfter

      await new Promise(r => setTimeout(r, 1000))
    }

    const elapsedMs = Date.now() - startMs
    console.log(
      `[sync] ${config.service}.${config.entity}: done — ${totalSynced} records across ${pageCount} page(s) in ${elapsedMs}ms ` +
      `(${lastSync ? 'incremental' : 'full'})`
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
