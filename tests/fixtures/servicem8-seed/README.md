# ServiceM8 seed fixtures

Used by `scripts/seed-servicem8.ts` to POST realistic demo data to a freshly
provisioned ServiceM8 trial account.

**Not to be confused with** `tests/fixtures/servicem8/` — those are canned API
responses for unit-testing the sync pipeline. These fixtures here are the
data we *push* into ServiceM8 before a sync.

## Structure

- `clients.json` — 15 clients. First 10 are **forced-overlap**: their names,
  emails, and phones match the corresponding entries in `scripts/seed-xero.ts`
  and `tests/fixtures/hubspot-seed/companies.json` so that the entity matcher
  (src/main/entity-matcher.ts) produces entity_links across all three systems.
  Last 5 are ServiceM8-only (non-overlap).
- `jobs.json` — ~20 jobs across the 15 clients, mixed statuses (Quote, Work
  Order, Completed, Invoice).
- `activities.json` — ~30 job activities (scheduled visits, work logs).
- `staff.json` — 5 staff.

## Matching strategy for the 10 overlap businesses

Because the existing Xero and HubSpot seed scripts don't populate ABN, the
ServiceM8→Xero link fires at **email tier (0.9)** via the shared email, and
ServiceM8→HubSpot fires at **fuzzy-name + phone (0.85)** via the shared
phone number. ABNs (deliberately checksum-invalid, synthetic) are included
to exercise the **ABN tier (1.0)** once the Xero/HubSpot seed scripts are
updated to stamp ABNs.

## Keys

Each fixture entry carries a client-side `clientKey` / `jobKey` / `staffKey`
string. These never leave the seeder — they let `jobs.json` reference
`clients.json` by logical name before ServiceM8 assigns UUIDs. The orchestrator
builds the key → UUID map as it POSTs.
