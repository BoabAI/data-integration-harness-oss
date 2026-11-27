// CLI: run the cross-system entity linker against the on-disk Electron DB.
//
// Use this after upgrading to the linker-enabled build to backfill links for
// customers already synced under the previous (unlinked) codebase. Safe to
// re-run — INSERT OR IGNORE on the composite PK means no duplicates.
//
// Usage:
//   npx tsx scripts/backfill-entity-links.ts [path-to-data.db]
//
// Default path: the Electron userData location for this app on the current OS.
// On macOS that's ~/Library/Application Support/business-insights/data.db.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, platform } from 'node:os'
import Database from 'better-sqlite3'
import { runEntityLinking } from '../src/main/entity-linker'

function defaultDbPath(): string {
  const home = homedir()
  switch (platform()) {
    case 'darwin':
      return join(home, 'Library', 'Application Support', 'business-insights', 'data.db')
    case 'win32':
      return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'business-insights', 'data.db')
    default:
      return join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'business-insights', 'data.db')
  }
}

async function main(): Promise<void> {
  const dbPath = process.argv[2] ?? defaultDbPath()
  if (!existsSync(dbPath)) {
    console.error(`[backfill] database not found at ${dbPath}`)
    console.error('[backfill] pass an explicit path as the first argument, or run the app once to create it.')
    process.exit(1)
  }

  console.log(`[backfill] opening ${dbPath}`)
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const before = (db.prepare(`SELECT COUNT(*) AS c FROM entity_links`).get() as any).c
  const t0 = Date.now()
  const written = runEntityLinking(db)
  const elapsed = Date.now() - t0
  const after = (db.prepare(`SELECT COUNT(*) AS c FROM entity_links`).get() as any).c

  console.log(`[backfill] done — ${written} new link(s) written in ${elapsed}ms`)
  console.log(`[backfill] entity_links: ${before} → ${after} rows`)
  db.close()
}

main().catch((err) => {
  console.error('[backfill] failed:', err)
  process.exit(1)
})
