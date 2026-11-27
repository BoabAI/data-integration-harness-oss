import type Database from 'better-sqlite3'

// Cross-system entity matcher (spec §5, plan §PR6).
//
// Given customer-like records from two systems (e.g. HubSpot companies +
// ServiceM8 clients), produce `entity_links` rows for pairs that refer to
// the same real-world business. Layered strategy:
//
//   1. ABN exact match                                 — confidence 1.0
//   2. Email exact match                               — confidence 0.9
//   3. Exact name match (identical after normalising)  — confidence 0.95
//   4. Fuzzy name + corroborating postcode OR phone    — confidence 0.85
//   5. Fuzzy name alone                                — confidence 0.7
//
// Only pairs with confidence ≥ 0.8 are persisted. A fuzzy-name match alone
// sits at 0.7 (below the bar) and is intentionally dropped — a shared
// company name is too weak a signal to auto-join on. But a fuzzy-name match
// backed by a second independent signal — same postcode OR same phone
// number — is strong enough: the chance of two unrelated businesses sharing
// both a near-identical name AND a postcode/phone is small enough for
// automatic linking. This is the "two weak signals make one strong signal"
// rationale discussed in spec §5.
//
// Below threshold we leave records unlinked — no manual linking UI — rather
// than fabricate joins a human would disagree with.

export const INSERT_CONFIDENCE_THRESHOLD = 0.8
export const NAME_SIMILARITY_THRESHOLD = 0.85

export type MatchMethod =
  | 'abn'
  | 'email'
  | 'name_exact'                // names identical after normalisation, 0.95
  | 'name_fuzzy'                // name alone, 0.7 — never persisted on its own
  | 'name_fuzzy+postcode'       // name corroborated by postcode, 0.85
  | 'name_fuzzy+phone'          // name corroborated by phone, 0.85

export interface CandidateRecord {
  source: string
  sourceId: string
  abn?: string | null
  email?: string | null
  name?: string | null
  // Corroborating signals used to upgrade a fuzzy-name match above the
  // 0.8 persistence threshold. Optional — callers pull these from each
  // provider's native schema (ServiceM8 clients carry a postcode; HubSpot
  // companies carry a phone; Xero contacts carry both). A match on either
  // one, combined with a fuzzy-name hit, is treated as strong enough.
  postcode?: string | null
  phone?: string | null
}

export interface MatchResult {
  a: CandidateRecord
  b: CandidateRecord
  method: MatchMethod
  confidence: number
}

// ----- Normalisers ---------------------------------------------------------

function normaliseAbn(abn: string | null | undefined): string | null {
  if (!abn) return null
  const stripped = abn.replace(/\s+/g, '')
  return stripped.length === 0 ? null : stripped
}

function normaliseEmail(email: string | null | undefined): string | null {
  if (!email) return null
  const trimmed = email.trim().toLowerCase()
  return trimmed.length === 0 ? null : trimmed
}

// AU postcodes are 4 digits. Some sources include whitespace or state
// prefixes ("NSW 2000"); strip to digits only and require exactly 4 to
// count as a comparable postcode. Anything else returns null rather than
// producing a spurious-looking match on, say, "2" vs "2".
export function normalisePostcode(postcode: string | null | undefined): string | null {
  if (!postcode) return null
  const digits = postcode.replace(/\D+/g, '')
  return digits.length === 4 ? digits : null
}

// Compare phone numbers by their last 9 digits. This deliberately
// sidesteps country-code normalisation: +61 3 9123 4567 → "61391234567",
// 03 9123 4567 → "0391234567", both end with "391234567". Short numbers
// (< 9 digits after stripping) won't reach here because we require 9.
// Non-digit characters — spaces, parens, dashes, dots — are stripped.
export function normalisePhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const digits = phone.replace(/\D+/g, '')
  if (digits.length < 9) return null
  return digits.slice(-9)
}

// Lowercase, strip punctuation, drop common legal suffixes. "Acme Pty Ltd."
// and "acme" normalise to "acme" so the fuzzy matcher sees them as the same.
const LEGAL_SUFFIX_RE =
  /\b(pty\s*ltd|p\/?l|ltd|limited|inc|incorporated|llc|gmbh|proprietary)\b\.?/g

export function normaliseName(name: string | null | undefined): string | null {
  if (!name) return null
  const lowered = name.toLowerCase()
  const stripped = lowered
    .replace(LEGAL_SUFFIX_RE, '')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped.length === 0 ? null : stripped
}

// ----- Levenshtein (iterative two-row DP, O(n*m) time, O(min(n,m)) space) --

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  // Keep the shorter string as the column so the row array is minimal.
  if (a.length > b.length) { const t = a; a = b; b = t }

  let prev = new Array<number>(a.length + 1)
  let curr = new Array<number>(a.length + 1)
  for (let i = 0; i <= a.length; i++) prev[i] = i

  for (let j = 1; j <= b.length; j++) {
    curr[0] = j
    for (let i = 1; i <= a.length; i++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[i] = Math.min(
        curr[i - 1] + 1,       // insertion
        prev[i] + 1,           // deletion
        prev[i - 1] + cost     // substitution
      )
    }
    const tmp = prev; prev = curr; curr = tmp
  }
  return prev[a.length]
}

/** Similarity in [0, 1]. 1 = identical, 0 = completely different. */
export function nameSimilarity(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1
  const dist = levenshtein(a, b)
  const maxLen = Math.max(a.length, b.length)
  return 1 - dist / maxLen
}

// ----- Pair matching -------------------------------------------------------

/**
 * Run the layered matcher over every A×B pair. Returns only matches at or
 * above the persistence threshold. The matcher is deterministic:
 *   - For a given A, we check each B in order and stop on the first strong
 *     match. This means if two B rows both ABN-match the same A, the
 *     earlier-listed wins; callers control ordering (we use source_id asc).
 */
export function matchCandidates(
  aList: CandidateRecord[],
  bList: CandidateRecord[]
): MatchResult[] {
  const out: MatchResult[] = []
  const takenB = new Set<string>()

  // Stable tie-break: scan A in input order; inside each A, scan B in
  // input order; take the first match at the strongest layer we can find.
  for (const a of aList) {
    let best: { b: CandidateRecord; method: MatchMethod; confidence: number } | null = null

    for (const b of bList) {
      const bKey = `${b.source}:${b.sourceId}`
      if (takenB.has(bKey)) continue

      const abnA = normaliseAbn(a.abn)
      const abnB = normaliseAbn(b.abn)
      if (abnA && abnB && abnA === abnB) {
        best = { b, method: 'abn', confidence: 1.0 }
        break
      }

      const emailA = normaliseEmail(a.email)
      const emailB = normaliseEmail(b.email)
      if (emailA && emailB && emailA === emailB) {
        if (!best || best.confidence < 0.9) best = { b, method: 'email', confidence: 0.9 }
        continue
      }

      const nameA = normaliseName(a.name)
      const nameB = normaliseName(b.name)
      if (nameA && nameB) {
        if (nameA === nameB) {
          // Names identical after normalisation. A strong-enough signal to
          // auto-join on its own — the canonical dataset deliberately gives
          // linked businesses an identical name across systems.
          if (!best || best.confidence < 0.95) best = { b, method: 'name_exact', confidence: 0.95 }
        } else if (nameSimilarity(nameA, nameB) >= NAME_SIMILARITY_THRESHOLD) {
          // Look for a corroborating signal on the same pair. Postcode
          // wins over phone only in the sense that we check it first for
          // a deterministic method label — both produce the same 0.85
          // confidence.
          const postA = normalisePostcode(a.postcode)
          const postB = normalisePostcode(b.postcode)
          const postcodeMatch = !!(postA && postB && postA === postB)

          const phoneA = normalisePhone(a.phone)
          const phoneB = normalisePhone(b.phone)
          const phoneMatch = !!(phoneA && phoneB && phoneA === phoneB)

          if (postcodeMatch) {
            if (!best || best.confidence < 0.85) best = { b, method: 'name_fuzzy+postcode', confidence: 0.85 }
          } else if (phoneMatch) {
            if (!best || best.confidence < 0.85) best = { b, method: 'name_fuzzy+phone', confidence: 0.85 }
          } else {
            // Name alone — 0.7, below threshold, will be dropped at insertion.
            if (!best || best.confidence < 0.7) best = { b, method: 'name_fuzzy', confidence: 0.7 }
          }
        }
      }
    }

    if (best && best.confidence >= INSERT_CONFIDENCE_THRESHOLD) {
      takenB.add(`${best.b.source}:${best.b.sourceId}`)
      out.push({ a, b: best.b, method: best.method, confidence: best.confidence })
    }
  }

  return out
}

// ----- Persistence ---------------------------------------------------------

/**
 * Canonicalise a source pair so the alphabetically-lower source is always
 * on the `_a` side. This keeps entity_links free of symmetrical duplicates.
 */
function canonicalPair(a: CandidateRecord, b: CandidateRecord): {
  source_a: string
  source_a_id: string
  source_b: string
  source_b_id: string
} {
  if (a.source < b.source) {
    return { source_a: a.source, source_a_id: a.sourceId, source_b: b.source, source_b_id: b.sourceId }
  }
  // Note: same-source pairs (a.source === b.source) are nonsensical for
  // cross-system linking — callers should filter them out. We still order
  // deterministically by sourceId to avoid duplicates if someone passes a
  // mixed list.
  return { source_a: b.source, source_a_id: b.sourceId, source_b: a.source, source_b_id: a.sourceId }
}

export function persistMatches(
  db: Database.Database,
  entityType: string,
  matches: MatchResult[]
): number {
  let written = 0
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO entity_links
      (entity_type, source_a, source_a_id, source_b, source_b_id, match_method, confidence)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const tx = db.transaction((rows: MatchResult[]) => {
    for (const m of rows) {
      if (m.a.source === m.b.source) continue
      const pair = canonicalPair(m.a, m.b)
      const res = stmt.run(
        entityType,
        pair.source_a, pair.source_a_id,
        pair.source_b, pair.source_b_id,
        m.method,
        m.confidence
      )
      if (res.changes > 0) written++
    }
  })
  tx(matches)

  return written
}
