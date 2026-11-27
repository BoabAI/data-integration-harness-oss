import Database from 'better-sqlite3'

export function openDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  return db
}

export function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      name        TEXT,
      email       TEXT,
      phone       TEXT,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id              INTEGER PRIMARY KEY,
      source          TEXT NOT NULL,
      source_id       TEXT NOT NULL,
      contact_source_id TEXT,
      invoice_number  TEXT,
      type            TEXT,
      status          TEXT,
      date            TEXT,
      due_date        TEXT,
      total           REAL,
      amount_due      REAL,
      extra_data      TEXT,
      created_at      TEXT DEFAULT (datetime('now')),
      updated_at      TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS invoice_line_items (
      id          INTEGER PRIMARY KEY,
      invoice_id  INTEGER REFERENCES invoices(id),
      description TEXT,
      quantity    REAL,
      unit_price  REAL,
      line_amount REAL,
      account_code TEXT,
      extra_data  TEXT
    );

    CREATE TABLE IF NOT EXISTS companies (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      name        TEXT NOT NULL,
      domain      TEXT,
      industry    TEXT,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS clients (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      name        TEXT NOT NULL,
      abn         TEXT,
      email       TEXT,
      phone       TEXT,
      address     TEXT,
      active      INTEGER DEFAULT 1,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_clients_abn ON clients(abn) WHERE abn IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_clients_email ON clients(email) WHERE email IS NOT NULL;

    CREATE TABLE IF NOT EXISTS deals (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      contact_source_id TEXT,
      deal_name   TEXT,
      deal_stage  TEXT,
      amount      REAL,
      close_date  TEXT,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id                     INTEGER PRIMARY KEY,
      source                 TEXT NOT NULL,
      source_id              TEXT NOT NULL,
      contact_source_id      TEXT,
      job_number             TEXT,
      status                 TEXT,
      total_price            REAL,
      generated_job_id       TEXT,
      date                   TEXT,
      queue_uuid             TEXT,
      category_uuid          TEXT,
      work_done_description  TEXT,
      payment_method         TEXT,
      edit_date              TEXT,
      extra_data             TEXT,
      created_at             TEXT DEFAULT (datetime('now')),
      updated_at             TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_contact_source_id
      ON jobs(source, contact_source_id) WHERE contact_source_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS job_materials (
      id               INTEGER PRIMARY KEY,
      source           TEXT NOT NULL,
      source_id        TEXT NOT NULL,
      job_source_id    TEXT,
      name             TEXT,
      description      TEXT,
      quantity         REAL,
      cost             REAL,
      price            REAL,
      tax_rate         REAL,
      category         TEXT,
      extra_data       TEXT,
      created_at       TEXT DEFAULT (datetime('now')),
      updated_at       TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_job_materials_job_source_id
      ON job_materials(source, job_source_id) WHERE job_source_id IS NOT NULL;

    CREATE VIEW IF NOT EXISTS quoted_jobs AS
      SELECT * FROM jobs WHERE source = 'servicem8' AND status = 'Quote';
    CREATE VIEW IF NOT EXISTS active_jobs AS
      SELECT * FROM jobs WHERE source = 'servicem8' AND status = 'Work Order';
    CREATE VIEW IF NOT EXISTS completed_jobs AS
      SELECT * FROM jobs WHERE source = 'servicem8' AND status = 'Completed';

    CREATE TABLE IF NOT EXISTS job_activities (
      id                      INTEGER PRIMARY KEY,
      source                  TEXT NOT NULL,
      source_id               TEXT NOT NULL,
      job_source_id           TEXT,
      staff_uuid              TEXT,
      start_date              TEXT,
      end_date                TEXT,
      activity_was_scheduled  INTEGER,
      activity_type           TEXT,
      extra_data              TEXT,
      created_at              TEXT DEFAULT (datetime('now')),
      updated_at              TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_job_activities_job_source_id
      ON job_activities(source, job_source_id) WHERE job_source_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_job_activities_staff_uuid
      ON job_activities(source, staff_uuid) WHERE staff_uuid IS NOT NULL;

    -- ServiceM8 payments against invoices. Kept in a dedicated table rather
    -- than folded into invoices because a single invoice can have multiple
    -- partial payments (deposit + balance). Keyed to the SM8 invoice uuid.
    CREATE TABLE IF NOT EXISTS payments (
      id                   INTEGER PRIMARY KEY,
      source               TEXT NOT NULL,
      source_id            TEXT NOT NULL,
      invoice_source_id    TEXT,
      amount               REAL,
      payment_date         TEXT,
      payment_method       TEXT,
      notes                TEXT,
      extra_data           TEXT,
      created_at           TEXT DEFAULT (datetime('now')),
      updated_at           TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_payments_invoice
      ON payments(source, invoice_source_id) WHERE invoice_source_id IS NOT NULL;

    -- Key/value store for UI-driven preferences that aren't per-record state
    -- (e.g. invoice_source_of_truth — which system wins when Xero and
    -- ServiceM8 both report the same invoice).
    CREATE TABLE IF NOT EXISTS app_settings (
      key         TEXT PRIMARY KEY,
      value       TEXT,
      updated_at  TEXT DEFAULT (datetime('now'))
    );

    -- Cross-system entity joins. A single row records that (e.g.) a
    -- HubSpot company and a ServiceM8 client refer to the same real-world
    -- business. Pairs are always stored in alphabetical source order
    -- (hubspot < servicem8 < xero) so no pair ever duplicates in both
    -- directions. Three-way identity across all three systems is the
    -- transitive closure of pairwise rows, computed in views.
    CREATE TABLE IF NOT EXISTS entity_links (
      entity_type   TEXT NOT NULL,
      source_a      TEXT NOT NULL,
      source_a_id   TEXT NOT NULL,
      source_b      TEXT NOT NULL,
      source_b_id   TEXT NOT NULL,
      match_method  TEXT NOT NULL,
      confidence    REAL NOT NULL,
      created_at    TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (entity_type, source_a, source_a_id, source_b, source_b_id)
    );

    CREATE TABLE IF NOT EXISTS sync_log (
      id              INTEGER PRIMARY KEY,
      service         TEXT NOT NULL,
      entity          TEXT,
      status          TEXT NOT NULL,
      records_synced  INTEGER DEFAULT 0,
      error_message   TEXT,
      started_at      TEXT DEFAULT (datetime('now')),
      completed_at    TEXT
    );

    CREATE TABLE IF NOT EXISTS dashboard_components (
      id          INTEGER PRIMARY KEY,
      type        TEXT NOT NULL,
      title       TEXT NOT NULL,
      query_name  TEXT NOT NULL,
      config      TEXT,
      position    INTEGER NOT NULL,
      size        TEXT DEFAULT 'medium',
      frequency   TEXT DEFAULT 'realtime',
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now'))
    );
  `)

  // ServiceM8 reference data. staff = technicians, queues = per-tenant
  // pipeline stages (Intake / Dispatch / Completed / …), categories = job
  // service lines (Plumbing / Electrical / …). jobs already carry
  // queue_uuid + category_uuid as raw strings — populating these tables
  // lets dashboards resolve those to names without re-fetching.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      first_name  TEXT,
      last_name   TEXT,
      email       TEXT,
      phone       TEXT,
      role        TEXT,
      active      INTEGER DEFAULT 1,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS queues (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      name        TEXT,
      active      INTEGER DEFAULT 1,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );

    CREATE TABLE IF NOT EXISTS categories (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      name        TEXT,
      colour      TEXT,
      active      INTEGER DEFAULT 1,
      extra_data  TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(source, source_id)
    );
  `)

  // Add company_id FK to contacts and deals (safe to re-run)
  const contactCols = db.prepare("PRAGMA table_info(contacts)").all() as { name: string }[]
  if (!contactCols.some(c => c.name === 'company_id')) {
    db.exec('ALTER TABLE contacts ADD COLUMN company_id INTEGER REFERENCES companies(id)')
  }

  const dealCols = db.prepare("PRAGMA table_info(deals)").all() as { name: string }[]
  if (!dealCols.some(c => c.name === 'company_id')) {
    db.exec('ALTER TABLE deals ADD COLUMN company_id INTEGER REFERENCES companies(id)')
  }
}

export function upsertRow(
  db: Database.Database,
  table: string,
  source: string,
  sourceId: string,
  data: Record<string, unknown>
): number {
  const columns = Object.keys(data)
  const allCols = ['source', 'source_id', ...columns, 'updated_at']
  const placeholders = allCols.map(() => '?').join(', ')
  const updateSet = [...columns, 'updated_at'].map(c => `${c} = excluded.${c}`).join(', ')

  const values = [source, sourceId, ...Object.values(data), new Date().toISOString().replace('T', ' ').slice(0, 19)]

  // RETURNING id matters: with `ON CONFLICT DO UPDATE`, SQLite does NOT
  // update lastInsertRowid on the UPDATE branch — it returns the rowid of
  // the most recent real INSERT on this connection, which is very likely a
  // row in some unrelated table the caller just upserted. Using the stale
  // id as a parent rowid for child inserts (e.g. invoice_line_items) causes
  // FOREIGN KEY constraint failures the moment bulk UPDATEs start landing
  // — which is exactly what happens on a force-full resync.
  const stmt = db.prepare(`
    INSERT INTO ${table} (${allCols.join(', ')})
    VALUES (${placeholders})
    ON CONFLICT(source, source_id) DO UPDATE SET ${updateSet}
    RETURNING id
  `)

  const row = stmt.get(...values) as { id: number }
  return row.id
}

export function logSync(
  db: Database.Database,
  service: string,
  entity: string,
  status: 'success' | 'error',
  recordsSynced: number,
  errorMessage?: string
): void {
  db.prepare(`
    INSERT INTO sync_log (service, entity, status, records_synced, error_message, completed_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
  `).run(service, entity, status, recordsSynced, errorMessage ?? null)
}

export function getLastSuccessfulSync(
  db: Database.Database,
  service: string,
  entity: string
): string | null {
  const row = db.prepare(`
    SELECT completed_at FROM sync_log
    WHERE service = ? AND entity = ? AND status = 'success'
    ORDER BY completed_at DESC LIMIT 1
  `).get(service, entity) as { completed_at: string } | undefined

  return row?.completed_at ?? null
}

/**
 * Read a value from `app_settings`. Returns null when the key has never been
 * set — callers distinguish "unset" (show the prompt) from "explicitly empty".
 */
export function getSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string | null }
    | undefined
  return row?.value ?? null
}

/**
 * Upsert a value in `app_settings`. The conflict clause also refreshes
 * `updated_at` so the UI can show when the decision was last changed.
 */
export function setSetting(db: Database.Database, key: string, value: string): void {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value)
}
