import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import { runEntityLinking } from '../../src/main/entity-linker'

// Integration-style test: seed each of clients/companies/contacts with
// customer-shaped rows the way the real syncs would, then run the linker
// and assert entity_links is populated correctly. This is the "why isn't
// it populating" regression we're guarding against — the matcher itself
// is fully covered in entity-matcher.test.ts, so the value here is in
// exercising the candidate builders (extra_data extraction) and the
// pairwise orchestration.

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

function insertSm8Client(
  sourceId: string,
  name: string,
  abn: string | null,
  email: string | null,
  phone: string | null,
  postCode: string | null
): void {
  db.prepare(
    `INSERT INTO clients (source, source_id, name, abn, email, phone, address, extra_data)
     VALUES ('servicem8', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    sourceId,
    name,
    abn,
    email,
    phone,
    null,
    JSON.stringify({ post_code: postCode })
  )
}

function insertHubspotCompany(
  sourceId: string,
  name: string,
  phone: string | null,
  zip: string | null
): void {
  db.prepare(
    `INSERT INTO companies (source, source_id, name, extra_data)
     VALUES ('hubspot', ?, ?, ?)`
  ).run(sourceId, name, JSON.stringify({ phone, zip }))
}

function insertXeroContact(
  sourceId: string,
  name: string,
  email: string | null,
  phone: string | null,
  abn: string | null
): void {
  db.prepare(
    `INSERT INTO contacts (source, source_id, name, email, phone, extra_data)
     VALUES ('xero', ?, ?, ?, ?, ?)`
  ).run(sourceId, name, email, phone, JSON.stringify({ TaxNumber: abn }))
}

describe('runEntityLinking', () => {
  it('links SM8 client ↔ Xero contact via shared ABN (1.0)', () => {
    insertSm8Client('sm-1', 'Murray Bridge Motors', '42804886085', 'a@example.com', '0885321100', '5253')
    insertXeroContact('xe-1', 'Murray Bridge Motors Pty Ltd', 'a@example.com', '0885321100', '42804886085')

    const written = runEntityLinking(db)
    expect(written).toBe(1)

    const row = db.prepare(
      `SELECT source_a, source_b, match_method, confidence
       FROM entity_links WHERE entity_type='customer'`
    ).get() as any
    expect(row.source_a).toBe('servicem8')
    expect(row.source_b).toBe('xero')
    expect(row.match_method).toBe('abn')
    expect(row.confidence).toBe(1.0)
  })

  it('links HubSpot company ↔ Xero contact via fuzzy-name + phone (0.85)', () => {
    insertHubspotCompany('hs-1', 'Marina Bay Boats', '0312345678', '2000')
    insertXeroContact('xe-2', 'Marina Bay Boat', 'info@marinabay.example', '0312345678', null)

    const written = runEntityLinking(db)
    expect(written).toBe(1)

    const row = db.prepare(
      `SELECT source_a, source_b, match_method FROM entity_links`
    ).get() as any
    expect(row.source_a).toBe('hubspot')
    expect(row.source_b).toBe('xero')
    expect(row.match_method).toBe('name_fuzzy+phone')
  })

  it('links SM8 ↔ HubSpot via fuzzy-name + postcode when ABN is absent', () => {
    insertSm8Client('sm-2', 'Glenelg Dental Practice', null, null, null, '5045')
    insertHubspotCompany('hs-2', 'Glenelg Dental Practices', null, '5045')

    const written = runEntityLinking(db)
    expect(written).toBe(1)
    const row = db.prepare(`SELECT match_method, source_a, source_b FROM entity_links`).get() as any
    expect(row.match_method).toBe('name_fuzzy+postcode')
    // alphabetical canonicalisation: hubspot < servicem8
    expect(row.source_a).toBe('hubspot')
    expect(row.source_b).toBe('servicem8')
  })

  it('produces three-way identity when all three systems overlap', () => {
    insertSm8Client('sm-3', 'Barossa Valley Wines', '44466222448', null, null, '5352')
    insertHubspotCompany('hs-3', 'Barossa Valley Wines', '0885632200', '5352')
    insertXeroContact('xe-3', 'Barossa Valley Wines', null, '0885632200', '44466222448')

    const written = runEntityLinking(db)
    // Expected pairs: sm8↔xero (ABN), hubspot↔xero (name+phone), hubspot↔sm8 (name+postcode)
    expect(written).toBe(3)
  })

  it('is idempotent — running twice produces the same row count', () => {
    insertSm8Client('sm-4', 'Whyalla Steel', '18404884444', null, null, null)
    insertXeroContact('xe-4', 'Whyalla Steel', null, null, '18404884444')

    const first = runEntityLinking(db)
    const second = runEntityLinking(db)
    expect(first).toBe(1)
    expect(second).toBe(0) // INSERT OR IGNORE on the composite PK

    const count = (db.prepare(`SELECT COUNT(*) AS c FROM entity_links`).get() as any).c
    expect(count).toBe(1)
  })

  it('does nothing when no overlapping records exist', () => {
    insertSm8Client('sm-5', 'Unique Outback Services', '11111111111', null, null, '4870')
    insertHubspotCompany('hs-5', 'Totally Different Co', null, '2000')
    insertXeroContact('xe-5', 'Another Unrelated', null, null, null)

    const written = runEntityLinking(db)
    expect(written).toBe(0)
  })

  it('does not match weak fuzzy-name-only (below 0.8 threshold)', () => {
    // Same name, no corroborating signals → confidence 0.7, dropped.
    insertSm8Client('sm-6', 'Stirling Garden Centre', null, null, null, null)
    insertHubspotCompany('hs-6', 'Stirling Garden Centre', null, null)

    const written = runEntityLinking(db)
    expect(written).toBe(0)
  })
})
