import type Database from 'better-sqlite3'
import {
  matchCandidates,
  persistMatches,
  type CandidateRecord
} from './entity-matcher'

// Orchestrates the cross-system entity linker. `entity-matcher.ts` supplies
// the layered matching + persistence primitives; this module is the glue
// that reads customer-shaped rows out of the three provider tables, builds
// CandidateRecord[] lists with the corroborating signals each provider
// carries in its own schema, then runs matchCandidates pairwise.
//
// Why per-provider builders: each table landed by the raw sync has a
// different shape. SM8's clients table carries abn + phone at the column
// level but keeps post_code inside extra_data JSON; HubSpot's companies
// table carries neither phone nor zip at column level (both live in
// extra_data, if present); Xero's contacts has email + phone columns plus
// a TaxNumber we stash in extra_data. The matcher is provider-agnostic —
// only these builders know where to dig.

function parseExtra(json: string | null): Record<string, any> {
  if (!json) return {}
  try { return JSON.parse(json) } catch { return {} }
}

function buildSm8ClientCandidates(db: Database.Database): CandidateRecord[] {
  const rows = db.prepare(
    `SELECT source_id, name, abn, email, phone, extra_data
     FROM clients WHERE source = 'servicem8' AND active = 1`
  ).all() as Array<{
    source_id: string; name: string | null; abn: string | null;
    email: string | null; phone: string | null; extra_data: string | null
  }>
  return rows.map(r => {
    const extra = parseExtra(r.extra_data)
    return {
      source: 'servicem8',
      sourceId: r.source_id,
      name: r.name,
      abn: r.abn,
      email: r.email,
      phone: r.phone,
      // SM8's /company endpoint returns post_code as a sibling of name — we
      // preserve the raw payload under extra_data, so pull it back out here.
      postcode: (extra.post_code ?? null) as string | null
    }
  })
}

function buildHubspotCompanyCandidates(db: Database.Database): CandidateRecord[] {
  const rows = db.prepare(
    `SELECT source_id, name, extra_data FROM companies WHERE source = 'hubspot'`
  ).all() as Array<{ source_id: string; name: string | null; extra_data: string | null }>
  return rows.map(r => {
    const extra = parseExtra(r.extra_data)
    // HubSpot's `companies` object exposes phone/zip as properties — we persist
    // only name/domain/industry at the column level, the rest live in extra_data.
    // Use hs_additional_emails or `email` if/when we start storing it; for now
    // neither field is populated for companies.
    return {
      source: 'hubspot',
      sourceId: r.source_id,
      name: r.name,
      abn: null,
      email: (extra.email ?? null) as string | null,
      phone: (extra.phone ?? null) as string | null,
      postcode: (extra.zip ?? null) as string | null
    }
  })
}

function buildXeroContactCandidates(db: Database.Database): CandidateRecord[] {
  const rows = db.prepare(
    `SELECT source_id, name, email, phone, extra_data
     FROM contacts WHERE source = 'xero'`
  ).all() as Array<{
    source_id: string; name: string | null; email: string | null;
    phone: string | null; extra_data: string | null
  }>
  return rows.map(r => {
    const extra = parseExtra(r.extra_data)
    return {
      source: 'xero',
      sourceId: r.source_id,
      name: r.name,
      abn: (extra.TaxNumber ?? null) as string | null,
      email: r.email,
      phone: r.phone,
      postcode: null
    }
  })
}

/**
 * Run the entity linker across all three providers. Inserts entity_links
 * rows with entity_type='customer' for every pairing (hubspot↔servicem8,
 * hubspot↔xero, servicem8↔xero) whose confidence clears the 0.8 threshold.
 *
 * Uses INSERT OR IGNORE on the composite primary key, so this is safe to
 * call repeatedly — running after every sync is the intended pattern.
 * Returns the number of rows newly written (existing rows don't count).
 */
export function runEntityLinking(db: Database.Database): number {
  const sm8 = buildSm8ClientCandidates(db)
  const hs = buildHubspotCompanyCandidates(db)
  const xe = buildXeroContactCandidates(db)

  let written = 0
  written += persistMatches(db, 'customer', matchCandidates(hs, sm8))
  written += persistMatches(db, 'customer', matchCandidates(hs, xe))
  written += persistMatches(db, 'customer', matchCandidates(sm8, xe))
  return written
}
