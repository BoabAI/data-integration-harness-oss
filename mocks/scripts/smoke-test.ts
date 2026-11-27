// End-to-end smoke test: drives the production sync engine against the local
// mock server. Run with the mock server already up:
//   npm run mock:server &
//   npm run mock:smoke
//
// Env must be set before importing prod modules so the URL constants in
// api-bases.ts resolve to the mock host. We use dynamic imports for that.
process.env.XERO_API_BASE = process.env.XERO_API_BASE ?? 'http://localhost:4747/xero'
process.env.XERO_IDENTITY_BASE = process.env.XERO_IDENTITY_BASE ?? 'http://localhost:4747/xero'
process.env.SERVICEM8_API_BASE = process.env.SERVICEM8_API_BASE ?? 'http://localhost:4747/servicem8'

async function main() {
  const Database = (await import('better-sqlite3')).default
  const { initializeSchema } = await import('../../src/main/db')
  const { syncEntity } = await import('../../src/main/sync')
  const { xeroContactsConfig, xeroInvoicesConfig } = await import('../../src/main/xero')
  const sm8 = await import('../../src/main/servicem8')

  const db = new Database(':memory:')
  initializeSchema(db)

  await syncEntity(db, xeroContactsConfig('fake-token', 'mock-tenant-0001'))
  const contactCount = (db.prepare('SELECT COUNT(*) AS n FROM contacts').get() as any).n
  if (contactCount !== 25) throw new Error(`expected 25 contacts, got ${contactCount}`)

  await syncEntity(db, xeroInvoicesConfig('fake-token', 'mock-tenant-0001'))
  const invoiceCount = (db.prepare('SELECT COUNT(*) AS n FROM invoices').get() as any).n
  if (invoiceCount !== 1207) throw new Error(`expected 1207 invoices, got ${invoiceCount}`)

  const lineCount = (db.prepare('SELECT COUNT(*) AS n FROM invoice_line_items').get() as any).n
  if (lineCount === 0) throw new Error('expected non-zero invoice_line_items')

  const apiKey = 'fake-api-key'
  const steps: Array<[string, any, string]> = [
    ['clients', sm8.servicem8ClientsConfig(apiKey), 'clients'],
    ['staff', sm8.servicem8StaffConfig(apiKey), 'staff'],
    ['queues', sm8.servicem8QueuesConfig(apiKey), 'queues'],
    ['categories', sm8.servicem8CategoriesConfig(apiKey), 'categories'],
    ['jobs', sm8.servicem8JobsConfig(apiKey), 'jobs'],
    ['job_materials', sm8.servicem8JobMaterialsConfig(apiKey), 'job_materials'],
    ['job_activities', sm8.servicem8JobActivitiesConfig(apiKey), 'job_activities'],
    ['sm8_invoices', sm8.servicem8InvoicesConfig(apiKey), "invoices WHERE source = 'servicem8'"],
    ['payments', sm8.servicem8PaymentsConfig(apiKey), 'payments']
  ]

  const counts: Record<string, number> = {}
  for (const [label, config, table] of steps) {
    await syncEntity(db, config)
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n
    if (!n || n <= 0) throw new Error(`expected non-zero ${label}, got ${n}`)
    counts[label] = n
  }

  const sm8Summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')
  console.log(`PASS — ${contactCount} contacts, ${invoiceCount} invoices, ${lineCount} line items; servicem8: ${sm8Summary}`)
}

main().catch(err => {
  console.error('FAIL —', err.message)
  process.exit(1)
})
