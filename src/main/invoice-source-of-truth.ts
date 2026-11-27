import type Database from 'better-sqlite3'
import { getSetting, setSetting } from './db'

// Per plan H1: when a customer uses BOTH Xero and ServiceM8 to bill, the same
// invoice can appear in both systems. We need a user-level preference for
// which system is the source of truth. This module is the main-process logic:
// detect conflicts, rebuild the `invoices_unified` view, persist the choice.
// The renderer-side modal is a thin shell over the IPC this module exposes.

export type InvoiceSource = 'xero' | 'servicem8'

export interface InvoiceConflict {
  invoice_number: string | null
  servicem8_source_id: string
  xero_source_id: string
}

/**
 * Pair Xero invoices with ServiceM8 invoices on:
 *   1. Explicit `servicem8_uuid` stamp inside `invoices.extra_data` (the Xero
 *      Connector stamps this on push, so it's the strongest signal), or
 *   2. Matching `invoice_number` between the two — weaker (collisions are
 *      possible with imported legacy data), but covers tenants that push
 *      invoices from SM8 via a non-Connector integration.
 *
 * Returns one row per conflict pair. No ordering guarantee — callers that
 * care should sort on `invoice_number`.
 */
export function detectInvoiceConflicts(db: Database.Database): InvoiceConflict[] {
  return db.prepare(`
    SELECT sm.source_id    AS servicem8_source_id,
           xr.source_id    AS xero_source_id,
           COALESCE(sm.invoice_number, xr.invoice_number) AS invoice_number
    FROM invoices sm
    JOIN invoices xr ON xr.source = 'xero'
      AND (
        json_extract(xr.extra_data, '$.servicem8_uuid') = sm.source_id
        OR (
          xr.invoice_number = sm.invoice_number
          AND xr.invoice_number IS NOT NULL
        )
      )
    WHERE sm.source = 'servicem8'
  `).all() as InvoiceConflict[]
}

/**
 * (Re)build the `invoices_unified` view. Called:
 *   - after every sync (so new invoices show up immediately)
 *   - when the user changes the source-of-truth setting
 *
 * Behaviour:
 *   - No source-of-truth set yet → view shows every invoice (incl. any
 *     duplicate pairs; the UI is expected to warn).
 *   - Source of truth = 'xero' → conflict pairs are deduped by hiding the
 *     ServiceM8 side. Non-conflicting ServiceM8 invoices still appear.
 *   - Source of truth = 'servicem8' → mirror of the above.
 *
 * We rebuild rather than CASE-statement because the SQL for "hide the loser
 * rows of conflict pairs" is the same shape in either direction, just with
 * swapped labels.
 */
export function rebuildInvoicesUnifiedView(
  db: Database.Database,
  sourceOfTruth: InvoiceSource | null
): void {
  db.exec('DROP VIEW IF EXISTS invoices_unified')

  if (sourceOfTruth === null) {
    db.exec('CREATE VIEW invoices_unified AS SELECT * FROM invoices')
    return
  }

  const winner = sourceOfTruth
  const loser: InvoiceSource = sourceOfTruth === 'xero' ? 'servicem8' : 'xero'

  // The inner SELECT enumerates every loser.source_id that has a
  // corresponding winner row. The outer view returns everything except those.
  // We parameterise via string interpolation of the literal values — they're
  // enum-constrained by the TypeScript type, so no injection risk.
  db.exec(`
    CREATE VIEW invoices_unified AS
    SELECT * FROM invoices
    WHERE NOT (
      source = '${loser}'
      AND source_id IN (
        SELECT loser_inv.source_id
        FROM invoices loser_inv
        JOIN invoices winner_inv ON winner_inv.source = '${winner}'
          AND (
            json_extract(winner_inv.extra_data, '$.servicem8_uuid') = loser_inv.source_id
            OR json_extract(loser_inv.extra_data, '$.servicem8_uuid') = winner_inv.source_id
            OR (
              winner_inv.invoice_number = loser_inv.invoice_number
              AND winner_inv.invoice_number IS NOT NULL
            )
          )
        WHERE loser_inv.source = '${loser}'
      )
    )
  `)
}

const SOURCE_OF_TRUTH_KEY = 'invoice_source_of_truth'

/** Read the persisted choice, or null if never set. */
export function getInvoiceSourceOfTruth(db: Database.Database): InvoiceSource | null {
  const v = getSetting(db, SOURCE_OF_TRUTH_KEY)
  return v === 'xero' || v === 'servicem8' ? v : null
}

/**
 * Persist the user's choice and rebuild the view in a single transaction so
 * observers never see a half-updated state.
 */
export function setInvoiceSourceOfTruth(
  db: Database.Database,
  choice: InvoiceSource
): void {
  const tx = db.transaction(() => {
    setSetting(db, SOURCE_OF_TRUTH_KEY, choice)
    rebuildInvoicesUnifiedView(db, choice)
  })
  tx()
}
