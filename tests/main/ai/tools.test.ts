import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { initializeSchema } from '../../../src/main/db'

// We test the tool handlers directly by reimporting the logic
// since the tool() wrapper is SDK-specific and needs a running process
import { createBusinessTool } from '../../../src/main/ai/tools'

let db: Database.Database
let dataDir: string
let skillsDir: string

// Extract the handler from the tool definition
function getHandler(businessTool: any) {
  return businessTool.handler
}

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)

  dataDir = mkdtempSync(join(tmpdir(), 'biz-test-'))
  skillsDir = join(dataDir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
})

describe('business_tool — query action', () => {
  it('runs an existing .sql file and returns saved source', async () => {
    writeFileSync(join(skillsDir, 'test_query.sql'), "SELECT 1 as val")

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'query', query_name: 'test_query' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.source).toBe('saved')
    expect(parsed.data).toEqual([{ val: 1 }])
  })

  it('executes new SQL, saves to file, appends to SKILL.md', async () => {
    // The tool deliberately rejects tableless SELECTs (see TABLELESS_QUERY
    // in src/main/ai/tools.ts) to stop the agent fabricating numbers with
    // SELECT literals instead of reading real data. So the test seeds one
    // contact row and the query reads from it — the computed `42 as answer`
    // still exercises the "new SQL / save / append to SKILL.md" path.
    db.prepare(
      `INSERT INTO contacts (source, source_id, name) VALUES ('test', 'c-1', 'Seed Co')`
    ).run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'query',
      query_name: 'new_query',
      sql: 'SELECT 42 as answer FROM contacts LIMIT 1',
      description: 'Returns 42'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.source).toBe('new')
    expect(parsed.data).toEqual([{ answer: 42 }])

    expect(existsSync(join(skillsDir, 'new_query.sql'))).toBe(true)
    const skillMd = readFileSync(join(dataDir, 'SKILL.md'), 'utf-8')
    expect(skillMd).toContain('new_query')
    expect(skillMd).toContain('Returns 42')
  })

  it('rejects non-SELECT SQL (DELETE)', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'query',
      query_name: 'bad',
      sql: 'DELETE FROM contacts'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)
  })

  it('rejects non-SELECT SQL (DROP)', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'query',
      query_name: 'bad',
      sql: 'DROP TABLE contacts'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)
  })

  it('rejects semicolon injection', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'query',
      query_name: 'injection',
      sql: "SELECT 1; DELETE FROM contacts"
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)
  })

  it('returns error for invalid SQL (bad table)', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'query',
      query_name: 'bad_table',
      sql: 'SELECT * FROM nonexistent_table'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)
  })
})

describe('business_tool — dashboard component actions', () => {
  it('get returns empty components initially', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'get_components' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.components).toEqual([])
  })

  it('add creates component with auto-assigned position', async () => {
    writeFileSync(join(skillsDir, 'revenue.sql'), 'SELECT SUM(total) as revenue FROM invoices')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'add_component',
      title: 'Total Revenue',
      type: 'number_box',
      query_name: 'revenue',
      config: '{"units":"currency","currency_code":"AUD"}',
      frequency: 'realtime'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.component.title).toBe('Total Revenue')
    expect(parsed.component.position).toBe(0)
    expect(parsed.component.frequency).toBe('realtime')
  })

  it('update partially updates a component', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT 1')
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'Rev', 'rev', 0, 'small', 'realtime')`).run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'update_component',
      id: 1,
      title: 'Revenue Updated'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.component.title).toBe('Revenue Updated')
    expect(parsed.component.type).toBe('number_box')
  })

  it('remove deletes and re-normalizes positions', async () => {
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'A', 'a', 0, 'small', 'realtime')`).run()
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'B', 'b', 1, 'small', 'realtime')`).run()
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'C', 'c', 2, 'small', 'realtime')`).run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    await handler({ action: 'remove_component', id: 2 }, {})

    const remaining = db.prepare('SELECT title, position FROM dashboard_components ORDER BY position').all() as any[]
    expect(remaining).toEqual([
      { title: 'A', position: 0 },
      { title: 'C', position: 1 }
    ])
  })

  it('reorder updates positions in transaction', async () => {
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'A', 'a', 0, 'small', 'realtime')`).run()
    db.prepare(`INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'B', 'b', 1, 'small', 'realtime')`).run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'reorder_components', ids: [2, 1] }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')

    const components = db.prepare('SELECT id, position FROM dashboard_components ORDER BY position').all() as any[]
    expect(components[0].id).toBe(2)
    expect(components[1].id).toBe(1)
  })
})

describe('business_tool — query management actions', () => {
  it('list_queries returns empty list when no queries exist', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'list_queries' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.queries).toEqual([])
  })

  it('list_queries returns queries with descriptions and used_by', async () => {
    // Create two saved queries
    writeFileSync(join(skillsDir, 'revenue.sql'), 'SELECT SUM(total) as revenue FROM invoices')
    writeFileSync(join(skillsDir, 'overdue.sql'), "SELECT * FROM invoices WHERE status = 'AUTHORISED'")

    // Write SKILL.md with descriptions
    writeFileSync(join(dataDir, 'SKILL.md'), '# Saved Queries\n\n---\n\n## revenue\nTotal revenue from all invoices\n\n## overdue\nOverdue invoices list\n')

    // Add a dashboard component referencing 'revenue'
    db.prepare("INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'Total Rev', 'revenue', 0, 'small', 'realtime')").run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'list_queries' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.queries).toHaveLength(2)

    const revenue = parsed.queries.find((q: any) => q.query_name === 'revenue')
    expect(revenue.description).toBe('Total revenue from all invoices')
    expect(revenue.used_by).toEqual([{ id: 1, title: 'Total Rev' }])

    const overdue = parsed.queries.find((q: any) => q.query_name === 'overdue')
    expect(overdue.description).toBe('Overdue invoices list')
    expect(overdue.used_by).toEqual([])
  })

  it('update_query overwrites sql file and returns updated results', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')
    writeFileSync(join(dataDir, 'SKILL.md'), '# Saved Queries\n\n---\n\n## rev\nOld description\n')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'update_query',
      query_name: 'rev',
      sql: "SELECT SUM(total) as revenue FROM invoices WHERE status != 'DRAFT'"
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')
    expect(parsed.source).toBe('updated')

    // Verify file was overwritten
    const savedSql = readFileSync(join(skillsDir, 'rev.sql'), 'utf-8')
    expect(savedSql).toBe("SELECT SUM(total) as revenue FROM invoices WHERE status != 'DRAFT'")
  })

  it('update_query updates SKILL.md description when provided', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')
    writeFileSync(join(dataDir, 'SKILL.md'), '# Saved Queries\n\n---\n\n## rev\nOld description\n')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    await handler({
      action: 'update_query',
      query_name: 'rev',
      sql: "SELECT SUM(total) as revenue FROM invoices WHERE status != 'DRAFT'",
      description: 'Revenue excluding drafts'
    }, {})

    const skillMd = readFileSync(join(dataDir, 'SKILL.md'), 'utf-8')
    expect(skillMd).toContain('Revenue excluding drafts')
    expect(skillMd).not.toContain('Old description')
  })

  it('update_query leaves SKILL.md alone when no description provided', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')
    writeFileSync(join(dataDir, 'SKILL.md'), '# Saved Queries\n\n---\n\n## rev\nOriginal description\n')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    await handler({
      action: 'update_query',
      query_name: 'rev',
      sql: "SELECT SUM(total) as revenue FROM invoices WHERE status = 'PAID'"
    }, {})

    const skillMd = readFileSync(join(dataDir, 'SKILL.md'), 'utf-8')
    expect(skillMd).toContain('Original description')
  })

  it('update_query rejects when query does not exist', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'update_query',
      query_name: 'nonexistent',
      sql: 'SELECT 1 FROM contacts'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(parsed.message).toContain('does not exist')
    expect(result.isError).toBe(true)
  })

  it('update_query rejects unsafe SQL', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'update_query',
      query_name: 'rev',
      sql: 'DROP TABLE invoices'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)

    // Verify original file was NOT overwritten
    const savedSql = readFileSync(join(skillsDir, 'rev.sql'), 'utf-8')
    expect(savedSql).toBe('SELECT SUM(total) as revenue FROM invoices')
  })

  it('delete_query removes sql file and SKILL.md entry', async () => {
    writeFileSync(join(skillsDir, 'old_query.sql'), 'SELECT 1 FROM contacts')
    writeFileSync(join(dataDir, 'SKILL.md'), '# Saved Queries\n\n---\n\n## old_query\nSome old query\n\n## other\nKeep this\n')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'delete_query', query_name: 'old_query' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('ok')

    // File should be gone
    expect(existsSync(join(skillsDir, 'old_query.sql'))).toBe(false)

    // SKILL.md should not contain old_query but should keep other
    const skillMd = readFileSync(join(dataDir, 'SKILL.md'), 'utf-8')
    expect(skillMd).not.toContain('old_query')
    expect(skillMd).toContain('## other')
    expect(skillMd).toContain('Keep this')
  })

  it('delete_query blocks when dashboard components reference the query', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')
    db.prepare("INSERT INTO dashboard_components (type, title, query_name, position, size, frequency) VALUES ('number_box', 'Total Revenue', 'rev', 0, 'small', 'realtime')").run()

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'delete_query', query_name: 'rev' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(parsed.message).toContain('Total Revenue')
    expect(parsed.message).toContain('Remove these components first')
    expect(result.isError).toBe(true)

    // File should still exist
    expect(existsSync(join(skillsDir, 'rev.sql'))).toBe(true)
  })

  it('delete_query rejects when query does not exist', async () => {
    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({ action: 'delete_query', query_name: 'ghost' }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(parsed.message).toContain('does not exist')
    expect(result.isError).toBe(true)
  })

  it('update_query rejects SQL that fails to execute', async () => {
    writeFileSync(join(skillsDir, 'rev.sql'), 'SELECT SUM(total) as revenue FROM invoices')

    const tool = createBusinessTool(db, dataDir)
    const handler = getHandler(tool)
    const result = await handler({
      action: 'update_query',
      query_name: 'rev',
      sql: 'SELECT * FROM nonexistent_table'
    }, {})

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.status).toBe('error')
    expect(result.isError).toBe(true)

    // Verify original file was NOT overwritten
    const savedSql = readFileSync(join(skillsDir, 'rev.sql'), 'utf-8')
    expect(savedSql).toBe('SELECT SUM(total) as revenue FROM invoices')
  })
})
