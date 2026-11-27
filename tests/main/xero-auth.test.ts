import { describe, it, expect } from 'vitest'
import { refreshAccessToken } from '../../src/main/xero'

describe('refreshAccessToken', () => {
  it('returns new access token and calls onTokenUpdate with both tokens', async () => {
    let savedAccess = ''
    let savedRefresh = ''

    const mockFetch: typeof fetch = async (_input, init) => {
      return new Response(
        JSON.stringify({
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          token_type: 'Bearer',
          expires_in: 1800
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const result = await refreshAccessToken(
      'my-client-id',
      'old-refresh-token',
      (access, refresh) => {
        savedAccess = access
        savedRefresh = refresh
      },
      mockFetch
    )

    expect(result).toBe('new-access-token')
    expect(savedAccess).toBe('new-access-token')
    expect(savedRefresh).toBe('new-refresh-token')
  })

  it('sends correct body params — client_id, grant_type, refresh_token — no client_secret', async () => {
    let capturedBody = ''

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = init?.body as string
      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          refresh_token: 'new-refresh'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await refreshAccessToken(
      'test-client-id',
      'test-refresh-token',
      () => {},
      mockFetch
    )

    const params = new URLSearchParams(capturedBody)
    expect(params.get('grant_type')).toBe('refresh_token')
    expect(params.get('client_id')).toBe('test-client-id')
    expect(params.get('refresh_token')).toBe('test-refresh-token')
    expect(params.has('client_secret')).toBe(false)
  })

  it('posts to the correct Xero token endpoint', async () => {
    let capturedUrl = ''

    const mockFetch: typeof fetch = async (input, _init) => {
      capturedUrl = typeof input === 'string' ? input : input.toString()
      return new Response(
        JSON.stringify({ access_token: 'a', refresh_token: 'r' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await refreshAccessToken('cid', 'rt', () => {}, mockFetch)
    expect(capturedUrl).toBe('https://identity.xero.com/connect/token')
  })

  it('throws on non-200 response with status code', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
    }

    await expect(
      refreshAccessToken('cid', 'bad-token', () => {}, mockFetch)
    ).rejects.toThrow('Token refresh failed: 401')
  })

  it('throws on server error', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Server Error', { status: 500, statusText: 'Internal Server Error' })
    }

    await expect(
      refreshAccessToken('cid', 'rt', () => {}, mockFetch)
    ).rejects.toThrow('Token refresh failed: 500')
  })
})
