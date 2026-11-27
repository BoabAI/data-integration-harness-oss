import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { initializeSchema } from '../../../src/main/db'
import { clearAllQueries, countClearable } from '../../../src/main/ai/tools'

let db: Database.Database
let dataDir: string
let skillsDir: string
let skillMdPath: string

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeSchema(db)

  dataDir = mkdtempSync(join(tmpdir(), 'clear-all-test-'))
  skillsDir = join(dataDir, 'skills')
  skillMdPath = join(dataDir, 'SKILL.md')
  mkdirSync(skillsDir, { recursive: true })
  writeFileSync(skillMdPath, '')
})

describe('clearAllQueries', () => {
  it('deletes all .sql files, truncates SKILL.md, and clears dashboard_components', () => {
    writeFileSync(join(skillsDir, 'q1.sql'), 'SELECT 1')
    writeFileSync(join(skillsDir, 'q2.sql'), 'SELECT 2')
    writeFileSync(skillMdPath, '\n## q1\nfirst query\n\n## q2\nsecond query\n')
    db.prepare(
      "INSERT INTO dashboard_components (type, title, query_name, position) VALUES ('chart','c1','q1',0)"
    ).run()
    db.prepare(
      "INSERT INTO dashboard_components (type, title, query_name, position) VALUES ('chart','c2','q2',1)"
    ).run()

    const result = clearAllQueries(db, skillsDir, skillMdPath)

    expect(result).toEqual({ deletedQueries: 2, deletedComponents: 2 })
    expect(readdirSync(skillsDir).filter(f => f.endsWith('.sql'))).toEqual([])
    expect(readFileSync(skillMdPath, 'utf-8')).toBe('')
    expect(db.prepare('SELECT COUNT(*) as n FROM dashboard_components').get()).toEqual({ n: 0 })
  })

  it('is idempotent when skills dir is already empty and no components exist', () => {
    const result = clearAllQueries(db, skillsDir, skillMdPath)
    expect(result).toEqual({ deletedQueries: 0, deletedComponents: 0 })
    expect(existsSync(skillMdPath)).toBe(true)
    expect(readFileSync(skillMdPath, 'utf-8')).toBe('')
  })

  it('leaves non-.sql files alone in the skills dir', () => {
    writeFileSync(join(skillsDir, 'q1.sql'), 'SELECT 1')
    writeFileSync(join(skillsDir, 'README.txt'), 'keep me')

    clearAllQueries(db, skillsDir, skillMdPath)

    expect(existsSync(join(skillsDir, 'README.txt'))).toBe(true)
    expect(existsSync(join(skillsDir, 'q1.sql'))).toBe(false)
  })

  it('handles missing SKILL.md gracefully by creating an empty one', () => {
    if (existsSync(skillMdPath)) unlinkSync(skillMdPath)
    writeFileSync(join(skillsDir, 'q1.sql'), 'SELECT 1')

    const result = clearAllQueries(db, skillsDir, skillMdPath)

    expect(result.deletedQueries).toBe(1)
    expect(readFileSync(skillMdPath, 'utf-8')).toBe('')
  })
})

describe('countClearable', () => {
  it('returns zero counts on a fresh state', () => {
    expect(countClearable(db, skillsDir)).toEqual({ queries: 0, components: 0 })
  })

  it('counts .sql files and dashboard_components rows', () => {
    writeFileSync(join(skillsDir, 'q1.sql'), 'SELECT 1')
    writeFileSync(join(skillsDir, 'q2.sql'), 'SELECT 2')
    writeFileSync(join(skillsDir, 'README.txt'), 'ignored')
    db.prepare(
      "INSERT INTO dashboard_components (type, title, query_name, position) VALUES ('chart','c1','q1',0)"
    ).run()

    expect(countClearable(db, skillsDir)).toEqual({ queries: 2, components: 1 })
  })

  it('returns zeros if skills dir does not exist', () => {
    const missing = join(dataDir, 'does-not-exist')
    expect(countClearable(db, missing)).toEqual({ queries: 0, components: 0 })
  })
})
