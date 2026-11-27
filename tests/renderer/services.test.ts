import { describe, it, expect, vi } from 'vitest'
import { SERVICES, resolveVisibleServices } from '../../src/renderer/src/config/services'

describe('resolveVisibleServices', () => {
  it('returns all services when every id is enabled', () => {
    const result = resolveVisibleServices(SERVICES, ['xero', 'hubspot', 'servicem8'])
    expect(result.map((s) => s.id)).toEqual(['xero', 'hubspot', 'servicem8'])
  })

  it('returns only the enabled subset, preserving registry order', () => {
    const result = resolveVisibleServices(SERVICES, ['servicem8', 'xero'])
    expect(result.map((s) => s.id)).toEqual(['xero', 'servicem8'])
  })

  it('returns an empty array when no ids are enabled', () => {
    expect(resolveVisibleServices(SERVICES, [])).toEqual([])
  })

  it('ignores unknown ids and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = resolveVisibleServices(SERVICES, ['xero', 'salesforce'])
    expect(result.map((s) => s.id)).toEqual(['xero'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('salesforce'))
    warn.mockRestore()
  })
})
