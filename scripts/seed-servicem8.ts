// CLI entry point for `npm run seed:servicem8`.
// Reads .env, loads fixtures, POSTs to ServiceM8, prints a summary.
//
// Usage:
//   SERVICEM8_API_KEY=xxx npm run seed:servicem8
// or put SERVICEM8_API_KEY in .env.
//
// Idempotent — rerunning against a partially-seeded account skips records
// that already look present (see seed-servicem8-lib.ts for the key strategy).

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSM8Client, seedAll, SeedFixtures } from './seed-servicem8-lib'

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

function loadFixtures(): SeedFixtures {
  const base = resolve(process.cwd(), 'tests/fixtures/servicem8-seed')
  return {
    clients: JSON.parse(readFileSync(resolve(base, 'clients.json'), 'utf8')),
    staff: JSON.parse(readFileSync(resolve(base, 'staff.json'), 'utf8')),
    jobs: JSON.parse(readFileSync(resolve(base, 'jobs.json'), 'utf8')),
    activities: JSON.parse(readFileSync(resolve(base, 'activities.json'), 'utf8'))
  }
}

async function main(): Promise<void> {
  loadDotEnv(resolve(process.cwd(), '.env'))

  const apiKey = process.env.SERVICEM8_API_KEY
  if (!apiKey) {
    console.error('ERROR: SERVICEM8_API_KEY is not set. Add it to .env or export it.')
    process.exit(1)
  }

  const fixtures = loadFixtures()
  console.log(
    `Seeding ServiceM8: ${fixtures.clients.length} clients, ` +
    `${fixtures.staff.length} staff, ${fixtures.jobs.length} jobs, ` +
    `${fixtures.activities.length} activities…`
  )

  const client = createSM8Client(apiKey)
  const summary = await seedAll(client, fixtures)

  console.log('')
  console.log('ServiceM8 seed complete.')
  console.log('')
  console.log(`Clients:    ${summary.clientsCreated} created / ${summary.clientsSkipped} skipped`)
  console.log(`  - ${summary.overlapNames.length} forced-overlap with Xero/HubSpot:`)
  for (const n of summary.overlapNames) console.log(`    ${n}`)
  console.log(`Staff:      ${summary.staffCreated} created / ${summary.staffSkipped} skipped`)
  console.log(`Jobs:       ${summary.jobsCreated} created / ${summary.jobsSkipped} skipped`)
  console.log(`Activities: ${summary.activitiesCreated} created / ${summary.activitiesSkipped} skipped`)
  console.log('')
  console.log('Next: run `npm run dev` and trigger a ServiceM8 sync from Settings.')
  console.log('Then the entity matcher should produce ≥10 links to each of Xero and HubSpot.')
}

main().catch((err) => {
  console.error('Seed failed:', err.message)
  process.exit(1)
})
