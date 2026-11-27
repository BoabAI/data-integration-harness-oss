// CLI entry point for `npm run seed:hubspot`.
// Reads .env, loads fixtures, POSTs to HubSpot, prints summary.
//
// IMPORTANT: Assumes a freshly-provisioned HubSpot test portal with the
// default sales pipeline and lifecycle stage set. Deal stage IDs
// (closedwon, contractsent, etc.) are default-pipeline values and will
// fail on portals where the default pipeline has been customised.

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHubspotClient, seedAll, SeedFixtures } from './seed-hubspot-lib'
import { toHubSpot } from '../src/main/projectors/to-hubspot'
import type { Business } from '../src/main/projectors/types'

// Known valid HubSpot industry enum values used in the fixtures.
// If any company in the fixture has an industry not in this list, we exit
// before making any HubSpot calls — a single unknown industry causes a 400
// that leaves the portal half-populated.
const KNOWN_HUBSPOT_INDUSTRIES = new Set([
  'AUTOMOTIVE',
  'FARMING',
  'FOOD_PRODUCTION',
  'RETAIL',
  'HEALTH_WELLNESS_AND_FITNESS',
  'MECHANICAL_OR_INDUSTRIAL_ENGINEERING',
  'WINE_AND_SPIRITS',
  'RESTAURANTS',
  'LEGAL_SERVICES',
  'LEISURE_TRAVEL_TOURISM',
  'CONSTRUCTION',
  'TRANSPORTATION_TRUCKING_RAILROAD',
  'INFORMATION_TECHNOLOGY_AND_SERVICES',
  'PRINTING',
  'RENEWABLES_ENVIRONMENT',
])

function loadDotEnv(path: string): void {
  if (!existsSync(path)) return
  const raw = readFileSync(path, 'utf8')
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (!(key in process.env)) process.env[key] = value
  }
}

// Derive HubSpot seed fixtures from the canonical dataset. Each business
// projects (via toHubSpot) into one company + its contacts + its deals;
// xeroMatch is the business's inXero flag — those companies have a Xero
// counterpart the sync will later link by name.
function loadFixtures(): SeedFixtures {
  const businesses: Business[] = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tests/fixtures/canonical/businesses.json'), 'utf8')
  )
  const inXero = new Map(businesses.map(b => [b.key, b.inXero]))
  const projected = businesses.map(toHubSpot)
  return {
    companies: projected.map(p => ({
      companyKey: p.company.companyKey,
      xeroMatch: inXero.get(p.company.companyKey) ?? false,
      properties: p.company.properties
    })),
    contacts: projected.flatMap(p => p.contacts),
    deals: projected.flatMap(p => p.deals)
  }
}

function validateIndustries(fixtures: SeedFixtures): void {
  const unknown = fixtures.companies
    .map(c => c.properties.industry as string | undefined)
    .filter((ind): ind is string => !!ind && !KNOWN_HUBSPOT_INDUSTRIES.has(ind))

  if (unknown.length > 0) {
    console.error('ERROR: Unknown HubSpot industry value(s) in companies fixture:')
    for (const ind of unknown) console.error(`  "${ind}"`)
    console.error(
      'HubSpot returns 400 for unknown industry enums. Add the value(s) above to\n' +
      'KNOWN_HUBSPOT_INDUSTRIES in scripts/seed-hubspot.ts if they are valid, or\n' +
      'fix the fixture.'
    )
    process.exit(1)
  }
}

async function main(): Promise<void> {
  loadDotEnv(resolve(process.cwd(), '.env'))

  const token = process.env.HUBSPOT_TOKEN
  if (!token) {
    console.error('ERROR: HUBSPOT_TOKEN is not set. Add it to .env or export it.')
    process.exit(1)
  }

  const fixtures = loadFixtures()

  // Pre-flight: validate all industry values before making any API calls.
  // A single unknown industry causes a 400 that leaves the portal half-populated.
  validateIndustries(fixtures)

  console.log(`Seeding: ${fixtures.companies.length} companies, ${fixtures.contacts.length} contacts, ${fixtures.deals.length} deals...`)

  const client = createHubspotClient(token)
  const summary = await seedAll(client, fixtures)

  console.log('')
  console.log('HubSpot seed complete.')
  console.log('')
  console.log(`Companies created: ${summary.companiesCreated} (${summary.companiesSkipped} skipped)`)
  console.log(`  - ${summary.xeroMatchDomains.length} Xero-matched`)
  console.log(`  - ${summary.companiesCreated - summary.xeroMatchDomains.length} new prospects`)
  console.log('')
  console.log(`Contacts created:  ${summary.contactsCreated} (${summary.contactsSkipped} skipped)`)
  console.log(`Deals created:     ${summary.dealsCreated} (${summary.dealsSkipped} skipped)`)
  console.log('')
  console.log('Xero match domains:')
  for (const d of summary.xeroMatchDomains) console.log(`  ${d}`)
  console.log('')
  console.log('Next: run `npm run dev` and trigger a HubSpot sync from Settings.')
}

main().catch(err => {
  console.error('Seed failed:', err.message)
  process.exit(1)
})
