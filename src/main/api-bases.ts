// API base URLs, overridable via env vars so the app can be pointed at the
// local mock server (mocks/server.ts) when trial credentials are unavailable.
// Defaults are the real production hosts.
export const XERO_API_BASE = process.env.XERO_API_BASE ?? 'https://api.xero.com'
export const XERO_IDENTITY_BASE =
  process.env.XERO_IDENTITY_BASE ?? 'https://identity.xero.com'
export const SERVICEM8_API_BASE =
  process.env.SERVICEM8_API_BASE ?? 'https://api.servicem8.com'
