import { describe, it, expect } from 'vitest'
import { candidateClaudePaths, pickExecutable } from '../../../src/main/ai/claude-path'

describe('candidateClaudePaths', () => {
  it('lists the native installer location first', () => {
    const paths = candidateClaudePaths('/Users/test')
    expect(paths[0]).toBe('/Users/test/.local/bin/claude')
  })

  it('includes the legacy local install location', () => {
    const paths = candidateClaudePaths('/Users/test')
    expect(paths).toContain('/Users/test/.claude/local/claude')
  })

  it('includes Homebrew locations', () => {
    const paths = candidateClaudePaths('/Users/test')
    expect(paths).toContain('/opt/homebrew/bin/claude')
    expect(paths).toContain('/usr/local/bin/claude')
  })
})

describe('pickExecutable', () => {
  it('returns the first executable candidate', () => {
    const result = pickExecutable(['/a/claude', '/b/claude'], (p) => p === '/a/claude')
    expect(result).toBe('/a/claude')
  })

  it('skips non-executable candidates', () => {
    const result = pickExecutable(['/a/claude', '/b/claude'], (p) => p === '/b/claude')
    expect(result).toBe('/b/claude')
  })

  it('returns null when no candidate is executable', () => {
    const result = pickExecutable(['/a/claude', '/b/claude'], () => false)
    expect(result).toBeNull()
  })
})
