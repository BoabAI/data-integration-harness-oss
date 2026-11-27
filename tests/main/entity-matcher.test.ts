import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSchema } from '../../src/main/db'
import {
  matchCandidates,
  persistMatches,
  normaliseName,
  normalisePostcode,
  normalisePhone,
  nameSimilarity,
  levenshtein,
  INSERT_CONFIDENCE_THRESHOLD,
  type CandidateRecord
} from '../../src/main/entity-matcher'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)
})

describe('normaliseName', () => {
  it('strips common legal suffixes', () => {
    expect(normaliseName('Acme Pty Ltd')).toBe('acme')
    expect(normaliseName('Acme P/L')).toBe('acme')
    expect(normaliseName('Acme Incorporated')).toBe('acme')
  })

  it('drops punctuation but preserves inner words', () => {
    expect(normaliseName('Acme & Co.')).toBe('acme co')
    expect(normaliseName('North-Side Plumbing!')).toBe('north side plumbing')
  })

  it('returns null on blank input', () => {
    expect(normaliseName('')).toBeNull()
    expect(normaliseName(null)).toBeNull()
    expect(normaliseName('   ')).toBeNull()
  })
})

describe('levenshtein + nameSimilarity', () => {
  it('computes classic distances', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    expect(levenshtein('acme', 'acme')).toBe(0)
    expect(levenshtein('', 'abc')).toBe(3)
  })

  it('similarity is 1.0 for identical, close to 0 for different', () => {
    expect(nameSimilarity('acme', 'acme')).toBe(1)
    expect(nameSimilarity('acme', 'xyzw')).toBe(0)
  })

  it('similarity across a typo is above the 0.85 threshold', () => {
    // "marina bay boats" vs "marina bay boat" (missing s) — should be close.
    expect(nameSimilarity('marina bay boats', 'marina bay boat')).toBeGreaterThanOrEqual(0.9)
  })
})

describe('matchCandidates — ABN layer', () => {
  const hubspot = (id: string, name: string, email: string | null, abn: string | null): CandidateRecord =>
    ({ source: 'hubspot', sourceId: id, name, email, abn })
  const servicem8 = (id: string, name: string, email: string | null, abn: string | null): CandidateRecord =>
    ({ source: 'servicem8', sourceId: id, name, email, abn })

  it('matches on identical ABN with confidence 1.0', () => {
    const a = [hubspot('HS-1', 'Totally Different Name', 'x@a', '11222333444')]
    const b = [servicem8('SM-1', 'Also Different', 'y@b', '11222333444')]
    const matches = matchCandidates(a, b)

    expect(matches).toHaveLength(1)
    expect(matches[0].method).toBe('abn')
    expect(matches[0].confidence).toBe(1.0)
  })

  it('tolerates whitespace in ABNs', () => {
    const a = [hubspot('HS-1', 'x', null, '11 222 333 444')]
    const b = [servicem8('SM-1', 'y', null, '11222333444')]
    expect(matchCandidates(a, b)).toHaveLength(1)
  })

  it('does not match on null ABNs even if both sides are null', () => {
    const a = [hubspot('HS-1', 'North-Side Plumbing', null, null)]
    const b = [servicem8('SM-1', 'Northside Plumbing', null, null)]
    // Fuzzy-similar names (not identical after normalisation) — name_fuzzy
    // confidence=0.7 is below the 0.8 insertion threshold, so nothing lands.
    // (Pure name matches are intentionally dropped per spec §5.)
    expect(matchCandidates(a, b)).toEqual([])
  })
})

describe('matchCandidates — email layer', () => {
  it('matches on case-insensitive email, confidence 0.9', () => {
    const a: CandidateRecord[] = [{ source: 'xero', sourceId: 'X-1', name: 'A', email: 'OPS@Foo.com', abn: null }]
    const b: CandidateRecord[] = [{ source: 'servicem8', sourceId: 'SM-1', name: 'B', email: 'ops@example.com', abn: null }]
    const matches = matchCandidates(a, b)

    expect(matches).toHaveLength(1)
    expect(matches[0].method).toBe('email')
    expect(matches[0].confidence).toBe(0.9)
  })

  it('does not false-match on empty-string email', () => {
    const a: CandidateRecord[] = [{ source: 'xero', sourceId: 'X-1', name: 'A', email: '', abn: null }]
    const b: CandidateRecord[] = [{ source: 'servicem8', sourceId: 'SM-1', name: 'B', email: '', abn: null }]
    expect(matchCandidates(a, b)).toEqual([])
  })
})

describe('matchCandidates — fuzzy name layer', () => {
  it('records a 0.7 name match only if it survives threshold (it does not alone)', () => {
    const a: CandidateRecord[] = [{ source: 'hubspot', sourceId: 'H', name: 'Marina Bay Boats', email: null, abn: null }]
    const b: CandidateRecord[] = [{ source: 'servicem8', sourceId: 'S', name: 'Marina Bay Boat', email: null, abn: null }]
    // Near-identical names (a one-character typo, not identical after
    // normalisation). Confidence would be 0.7 — below the 0.8 persistence
    // threshold. Spec is explicit: name-only matches don't enter entity_links.
    expect(matchCandidates(a, b)).toEqual([])
  })

  it('when ABN also matches, 1.0 wins over the name match', () => {
    const a: CandidateRecord[] = [{ source: 'hubspot', sourceId: 'H', name: 'Acme', email: null, abn: '111' }]
    const b: CandidateRecord[] = [{ source: 'servicem8', sourceId: 'S', name: 'Different Acme', email: null, abn: '111' }]
    const matches = matchCandidates(a, b)
    expect(matches[0].method).toBe('abn')
    expect(matches[0].confidence).toBe(1.0)
  })
})

describe('normalisePostcode', () => {
  it('returns the 4-digit AU postcode', () => {
    expect(normalisePostcode('2000')).toBe('2000')
    expect(normalisePostcode('  2000 ')).toBe('2000')
  })

  it('strips surrounding state prefixes and whitespace', () => {
    expect(normalisePostcode('NSW 2000')).toBe('2000')
    expect(normalisePostcode('VIC-3000')).toBe('3000')
  })

  it('rejects anything that isn\'t exactly 4 digits', () => {
    expect(normalisePostcode('200')).toBeNull()
    expect(normalisePostcode('20000')).toBeNull()
    expect(normalisePostcode('')).toBeNull()
    expect(normalisePostcode(null)).toBeNull()
    expect(normalisePostcode('abcd')).toBeNull()
  })
})

describe('normalisePhone', () => {
  it('strips formatting and keeps the last 9 digits', () => {
    expect(normalisePhone('03 9123 4567')).toBe('391234567')
    expect(normalisePhone('(03) 9123-4567')).toBe('391234567')
  })

  it('normalises +61 and 0 prefixes to the same 9-digit tail', () => {
    // +61 3 9123 4567 == 03 9123 4567, last 9 digits both "391234567".
    expect(normalisePhone('+61 3 9123 4567')).toBe('391234567')
    expect(normalisePhone('03 9123 4567')).toBe('391234567')
  })

  it('returns null for short numbers', () => {
    expect(normalisePhone('1234')).toBeNull()
    expect(normalisePhone('')).toBeNull()
    expect(normalisePhone(null)).toBeNull()
  })
})

describe('matchCandidates — fuzzy name + corroborating signal', () => {
  it('fuzzy name + matching postcode crosses the threshold (0.85, name_fuzzy+postcode)', () => {
    const a: CandidateRecord[] = [{
      source: 'hubspot', sourceId: 'H', name: 'Marina Bay Boats',
      email: null, abn: null, postcode: '2000'
    }]
    const b: CandidateRecord[] = [{
      source: 'servicem8', sourceId: 'S', name: 'Marina Bay Boat',
      email: null, abn: null, postcode: '2000'
    }]
    const matches = matchCandidates(a, b)

    expect(matches).toHaveLength(1)
    expect(matches[0].method).toBe('name_fuzzy+postcode')
    expect(matches[0].confidence).toBe(0.85)
  })

  it('fuzzy name + matching phone crosses the threshold (0.85, name_fuzzy+phone)', () => {
    const a: CandidateRecord[] = [{
      source: 'hubspot', sourceId: 'H', name: 'North-Side Plumbing',
      email: null, abn: null, phone: '+61 3 9123 4567'
    }]
    const b: CandidateRecord[] = [{
      source: 'servicem8', sourceId: 'S', name: 'Northside Plumbing',
      email: null, abn: null, phone: '03 9123 4567'
    }]
    const matches = matchCandidates(a, b)

    expect(matches).toHaveLength(1)
    expect(matches[0].method).toBe('name_fuzzy+phone')
    expect(matches[0].confidence).toBe(0.85)
  })

  it('postcode wins the method label when both postcode and phone match', () => {
    const a: CandidateRecord[] = [{
      source: 'hubspot', sourceId: 'H', name: 'North-Side Plumbing',
      email: null, abn: null, postcode: '2000', phone: '03 9123 4567'
    }]
    const b: CandidateRecord[] = [{
      source: 'servicem8', sourceId: 'S', name: 'Northside Plumbing',
      email: null, abn: null, postcode: '2000', phone: '03 9123 4567'
    }]
    const matches = matchCandidates(a, b)
    expect(matches[0].method).toBe('name_fuzzy+postcode')
    expect(matches[0].confidence).toBe(0.85)
  })

  it('fuzzy name but non-matching postcode/phone does NOT cross the threshold', () => {
    const a: CandidateRecord[] = [{
      source: 'hubspot', sourceId: 'H', name: 'Marina Bay Boats',
      email: null, abn: null, postcode: '2000', phone: '03 9123 4567'
    }]
    const b: CandidateRecord[] = [{
      source: 'servicem8', sourceId: 'S', name: 'Marina Bay Boat',
      email: null, abn: null, postcode: '3000', phone: '02 8888 9999'
    }]
    // Name matches but both corroborating signals disagree — too ambiguous
    // to auto-link. Same business name in different city/phone looks like
    // coincident naming, not the same business.
    expect(matchCandidates(a, b)).toEqual([])
  })

  it('email still beats a corroborated fuzzy-name match (stronger layer wins)', () => {
    const a: CandidateRecord[] = [{
      source: 'hubspot', sourceId: 'H', name: 'Acme',
      email: 'ops@example.com', abn: null, postcode: '2000'
    }]
    const b: CandidateRecord[] = [{
      source: 'servicem8', sourceId: 'S', name: 'Acme',
      email: 'ops@example.com', abn: null, postcode: '2000'
    }]
    const matches = matchCandidates(a, b)
    expect(matches[0].method).toBe('email')
    expect(matches[0].confidence).toBe(0.9)
  })
})

describe('matchCandidates — determinism + no double-linking', () => {
  it('each B is claimed by at most one A (first wins)', () => {
    const a: CandidateRecord[] = [
      { source: 'hubspot', sourceId: 'H-1', name: 'x', email: null, abn: '111' },
      { source: 'hubspot', sourceId: 'H-2', name: 'y', email: null, abn: '111' }
    ]
    const b: CandidateRecord[] = [
      { source: 'servicem8', sourceId: 'S-1', name: 'x', email: null, abn: '111' }
    ]
    const matches = matchCandidates(a, b)
    expect(matches).toHaveLength(1)
    expect(matches[0].a.sourceId).toBe('H-1')
  })
})

describe('persistMatches', () => {
  it('writes canonical (alphabetical) source pairs', () => {
    // servicem8 < xero — so in the stored row, servicem8 is _a and xero is _b
    const matches = matchCandidates(
      [{ source: 'xero', sourceId: 'X-1', name: 'A', email: 'x@example.com', abn: null }],
      [{ source: 'servicem8', sourceId: 'S-1', name: 'A', email: 'x@example.com', abn: null }]
    )
    const written = persistMatches(db, 'customer', matches)
    expect(written).toBe(1)

    const rows = db.prepare('SELECT * FROM entity_links').all() as any[]
    expect(rows).toHaveLength(1)
    expect(rows[0].source_a).toBe('servicem8')
    expect(rows[0].source_b).toBe('xero')
    expect(rows[0].entity_type).toBe('customer')
    expect(rows[0].match_method).toBe('email')
    expect(rows[0].confidence).toBe(0.9)
  })

  it('is idempotent — re-running the matcher does not create duplicates', () => {
    const runs = () => {
      const matches = matchCandidates(
        [{ source: 'hubspot', sourceId: 'H', name: 'A', email: null, abn: '111' }],
        [{ source: 'servicem8', sourceId: 'S', name: 'A', email: null, abn: '111' }]
      )
      return persistMatches(db, 'customer', matches)
    }
    expect(runs()).toBe(1)
    expect(runs()).toBe(0)  // PK conflict → INSERT OR IGNORE → 0 new rows

    const count = db.prepare('SELECT COUNT(*) AS n FROM entity_links').get() as { n: number }
    expect(count.n).toBe(1)
  })

  it('skips same-source "matches" defensively', () => {
    const matches = [{
      a: { source: 'xero', sourceId: 'X-1', name: 'A' },
      b: { source: 'xero', sourceId: 'X-2', name: 'A' },
      method: 'email' as const,
      confidence: 0.9
    }]
    expect(persistMatches(db, 'customer', matches)).toBe(0)
  })
})

describe('matchCandidates threshold is the constant we export', () => {
  it('exports 0.8', () => {
    expect(INSERT_CONFIDENCE_THRESHOLD).toBe(0.8)
  })
})

describe('matchCandidates — name_exact layer', () => {
  it('persists an exact normalised-name match at 0.95 with no corroborating signal', () => {
    const a: CandidateRecord[] = [{ source: 'hubspot', sourceId: 'h1', name: 'Norwood Auto Detailing' }]
    const b: CandidateRecord[] = [{ source: 'xero', sourceId: 'x1', name: 'Norwood Auto Detailing' }]
    const m = matchCandidates(a, b)
    expect(m).toHaveLength(1)
    expect(m[0].method).toBe('name_exact')
    expect(m[0].confidence).toBe(0.95)
  })

  it('treats names equal after normalisation (suffix/punctuation) as exact', () => {
    const a: CandidateRecord[] = [{ source: 'hubspot', sourceId: 'h1', name: 'Banksia Ridge Wind Farms Pty Ltd' }]
    const b: CandidateRecord[] = [{ source: 'xero', sourceId: 'x1', name: 'Banksia Ridge Wind Farms' }]
    const m = matchCandidates(a, b)
    expect(m).toHaveLength(1)
    expect(m[0].method).toBe('name_exact')
  })

  it('does NOT persist a near-but-inexact name match without corroboration', () => {
    const a: CandidateRecord[] = [{ source: 'hubspot', sourceId: 'h1', name: 'Quokka Cove Electrical Services' }]
    const b: CandidateRecord[] = [{ source: 'xero', sourceId: 'x1', name: 'Quokka Cove Electrical Service' }]
    const m = matchCandidates(a, b)
    expect(m).toHaveLength(0)
  })
})
