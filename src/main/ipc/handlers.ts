import { ipcMain, shell, app, BrowserWindow } from 'electron'
import { createServer, type Server } from 'http'
import { randomBytes, createHash } from 'crypto'
import { join } from 'path'
import { saveCredential, getCredential } from '../credentials'
import type Database from 'better-sqlite3'
import { BusinessAgent } from '../ai/agent'
import { clearAllQueries, countClearable } from '../ai/tools'
import { syncEntity } from '../sync'
import { searchEntity } from '../search-sync'
import { xeroContactsConfig, xeroInvoicesConfig, refreshAccessToken } from '../xero'
import { hubspotCompaniesConfig, hubspotContactsConfig, hubspotDealsConfig, syncHubSpotAssociations } from '../hubspot'
import { runServiceM8Sync as runServiceM8SyncPipeline } from '../servicem8'
import { runEntityLinking } from '../entity-linker'
import { XERO_API_BASE, XERO_IDENTITY_BASE, SERVICEM8_API_BASE } from '../api-bases'
import { getMockMode, setMockMode } from '../mock-mode'
import {
  detectInvoiceConflicts,
  rebuildInvoicesUnifiedView,
  getInvoiceSourceOfTruth,
  setInvoiceSourceOfTruth,
  type InvoiceSource
} from '../invoice-source-of-truth'

function getXeroClientId(): string {
  return getCredential('xero_client_id') ?? process.env.XERO_CLIENT_ID ?? ''
}

// Diagnostic helper: Node's `fetch` (undici) throws a generic `TypeError: fetch
// failed` and stashes the real cause — ENOTFOUND, ECONNREFUSED, TLS/cert
// errors, timeouts — on `err.cause`, sometimes nested several levels deep.
// `err.message` alone never tells you what actually broke. Unwrap the chain.
function describeError(err: unknown): string {
  const parts: string[] = []
  let current: unknown = err
  let depth = 0
  while (current && depth < 6) {
    if (current instanceof Error) {
      const e = current as Error & { code?: string; errno?: number; syscall?: string; hostname?: string }
      let line = `${e.name}: ${e.message}`
      const extras: string[] = []
      if (e.code) extras.push(`code=${e.code}`)
      if (e.syscall) extras.push(`syscall=${e.syscall}`)
      if (e.errno != null) extras.push(`errno=${e.errno}`)
      if (e.hostname) extras.push(`hostname=${e.hostname}`)
      if (extras.length) line += ` [${extras.join(' ')}]`
      parts.push(line)
      current = e.cause
    } else {
      parts.push(String(current))
      current = undefined
    }
    depth++
  }
  return parts.join(' <- cause: ')
}

const VALIDATION_ENDPOINTS: Record<string, { url: string; authHeader: (token: string) => Record<string, string> }> = {
  xero: {
    url: `${XERO_API_BASE}/connections`,
    authHeader: (token) => ({ Authorization: `Bearer ${token}` })
  },
  hubspot: {
    // Use a minimal CRM read instead of /account-info/v3/api-usage (returns 404 — HubSpot
    // removed that endpoint). This doubles as a scope check: if the token can't read
    // companies, the sync would fail anyway.
    url: 'https://api.hubapi.com/crm/v3/objects/companies?limit=1',
    authHeader: (token) => ({ Authorization: `Bearer ${token}` })
  },
  servicem8: {
    url: `${SERVICEM8_API_BASE}/api_1.0/staff.json`,
    authHeader: (token) => ({ 'X-API-Key': token })
  }
}

export function registerIpcHandlers(db: Database.Database): void {
  ipcMain.handle('mock-mode:get', async () => ({ enabled: getMockMode() }))

  ipcMain.handle('mock-mode:set', async (_event, enabled: boolean) => {
    setMockMode(enabled)
    if (enabled) {
      // Seed fake credentials so validation/sync paths don't bail before
      // ever reaching the mock server. The mock ignores token contents — any
      // non-empty value is accepted.
      saveCredential('xero_client_id', 'mock-client-id')
      saveCredential('xero_access_token', 'mock-access-token')
      saveCredential('xero_refresh_token', 'mock-refresh-token')
      saveCredential('xero_tenant_id', 'mock-tenant-0001')
      saveCredential('servicem8', 'mock-api-key')
    }
    // Relaunch is required because src/main/api-bases.ts captures the env
    // vars at module load time. In dev (ELECTRON_RENDERER_URL set), skip the
    // relaunch — Electron's relaunch kills the parent electron-vite process,
    // leaving the spawned app with no Vite renderer to load (white screen).
    // The dev user restarts `npm run dev` manually.
    if (process.env.ELECTRON_RENDERER_URL) {
      app.quit()
      return { success: true, devRestartRequired: true }
    }
    app.relaunch()
    app.quit()
    return { success: true }
  })

  ipcMain.handle('credentials:get', async (_event, service: string) => {
    const value = getCredential(service)
    if (!value) return null
    return value.slice(0, 4) + '****'
  })

  ipcMain.handle('credentials:validate', async (_event, service: string) => {
    try {
      const endpoint = VALIDATION_ENDPOINTS[service]
      if (!endpoint) return { valid: false, error: 'Unknown service' }

      let token: string | null = null
      if (service === 'xero') {
        token = getCredential('xero_access_token')
      } else {
        token = getCredential(service)
      }

      if (!token) return { valid: false, error: 'No credentials stored' }

      const response = await fetch(endpoint.url, {
        headers: endpoint.authHeader(token)
      })

      if (response.ok) return { valid: true }
      return { valid: false, error: `API returned ${response.status}` }
    } catch (err: any) {
      return { valid: false, error: err.message }
    }
  })

  if (db) {
    const dataDir = app.getPath('userData')
    const notifyDashboardChanged = () => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('dashboard:changed')
      }
    }
    const agent = new BusinessAgent(db, dataDir, notifyDashboardChanged)

    ipcMain.handle('ai:ask', async (event, question: string) => {
      const t0 = performance.now()
      console.log(`[timing] ai:ask handler called`)
      try {
        const response = await agent.ask(question, (text, type) => {
          event.sender.send('ai:chunk', { text, type })
        })
        console.log(`[timing] ai:ask total round-trip: ${(performance.now() - t0).toFixed(0)}ms`)
        event.sender.send('dashboard:changed')
        return { success: true, response }
      } catch (err: any) {
        console.log(`[timing] ai:ask error after: ${(performance.now() - t0).toFixed(0)}ms - ${err.message}`)
        return { success: false, error: err.message }
      }
    })

    ipcMain.handle('ai:check-auth', async () => {
      return agent.checkAuth()
    })

    ipcMain.handle('dashboard:get-components', async () => {
      const startedAt = performance.now()
      const components = db.prepare('SELECT * FROM dashboard_components ORDER BY position').all() as any[]
      const elapsed = (performance.now() - startedAt).toFixed(0)
      console.log(`[dashboard] get-components: ${components.length} rows in ${elapsed}ms`)
      return components
    })

    // Run the cross-system entity linker after any provider sync completes.
    // INSERT OR IGNORE in persistMatches makes this safe to call repeatedly —
    // existing rows are untouched, new pairings are added. Wrapped in a
    // try/catch so a linker failure can never mask a successful sync.
    const runEntityLinkingSafe = (trigger: string): void => {
      try {
        const t0 = Date.now()
        const written = runEntityLinking(db)
        console.log(
          `[entity-link] triggered by ${trigger}: ${written} new link(s) in ${Date.now() - t0}ms`
        )
      } catch (err: any) {
        console.error(`[entity-link] post-${trigger} linking failed: ${err.message}`)
      }
    }

    const notifySyncStatus = (service: string, entity: string, status: 'syncing' | 'done' | 'error') => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('sync:status', { service, entity, status })
      }
    }

    async function runXeroSync(trigger: string = 'unknown'): Promise<{ success: boolean; error?: string }> {
      const accessToken = getCredential('xero_access_token')
      const refreshToken = getCredential('xero_refresh_token')
      const tenantId = getCredential('xero_tenant_id')

      if (!accessToken || !refreshToken || !tenantId) {
        console.log(`[sync] xero: skipped (${trigger}) — Xero not connected`)
        return { success: false, error: 'Xero not connected' }
      }

      console.log(`[sync] xero: run begin (trigger=${trigger})`)
      const runStart = Date.now()

      const clientId = getXeroClientId()
      const makeOnUnauthorized = (rt: { value: string }) => async () => {
        const newAccess = await refreshAccessToken(
          clientId,
          rt.value,
          (newAccessToken, newRefreshToken) => {
            saveCredential('xero_access_token', newAccessToken)
            saveCredential('xero_refresh_token', newRefreshToken)
            rt.value = newRefreshToken
          }
        )
        return {
          Authorization: `Bearer ${newAccess}`,
          'xero-tenant-id': tenantId,
          Accept: 'application/json'
        }
      }

      const rt = { value: refreshToken }

      try {
        const contactsConfig = xeroContactsConfig(accessToken, tenantId)
        contactsConfig.onUnauthorized = makeOnUnauthorized(rt)
        contactsConfig.onProgress = notifySyncStatus
        await syncEntity(db, contactsConfig)

        const latestAccess = getCredential('xero_access_token') ?? accessToken
        const invoicesConfig = xeroInvoicesConfig(latestAccess, tenantId)
        invoicesConfig.onUnauthorized = makeOnUnauthorized(rt)
        invoicesConfig.onProgress = notifySyncStatus
        await syncEntity(db, invoicesConfig)

        console.log(`[sync] xero: run complete in ${Date.now() - runStart}ms`)
        runEntityLinkingSafe('xero')
        notifyDashboardChanged()
        return { success: true }
      } catch (err: any) {
        console.error(`[sync] xero: run failed after ${Date.now() - runStart}ms — ${err.message}`)
        return { success: false, error: err.message }
      }
    }

    ipcMain.handle('xero:sync', () => runXeroSync('manual-ipc'))

    // Auto-sync on app start if Xero is connected
    setTimeout(() => {
      if (getCredential('xero_access_token')) {
        runXeroSync('auto-startup').catch((err) => console.error('[sync] auto-sync failed:', err.message))
      }
    }, 2000)

    // Daily sync timer
    setInterval(() => {
      if (getCredential('xero_access_token')) {
        runXeroSync('auto-daily').catch((err) => console.error('[sync] daily sync failed:', err.message))
      }
    }, 24 * 60 * 60 * 1000)

    async function runHubSpotSync(trigger: string = 'unknown'): Promise<{ success: boolean; error?: string }> {
      const accessToken = getCredential('hubspot')
      if (!accessToken) {
        console.log(`[sync] hubspot: skipped (${trigger}) — no credentials stored`)
        return { success: false, error: 'HubSpot not connected' }
      }

      console.log(`[sync] hubspot: run begin (trigger=${trigger})`)
      const runStart = Date.now()

      try {
        const companiesConfig = hubspotCompaniesConfig(accessToken)
        companiesConfig.onProgress = notifySyncStatus
        await searchEntity(db, companiesConfig)

        const contactsConfig = hubspotContactsConfig(accessToken)
        contactsConfig.onProgress = notifySyncStatus
        await searchEntity(db, contactsConfig)

        const dealsConfig = hubspotDealsConfig(accessToken)
        dealsConfig.onProgress = notifySyncStatus
        await searchEntity(db, dealsConfig)

        await syncHubSpotAssociations(db, accessToken)

        console.log(`[sync] hubspot: run complete in ${Date.now() - runStart}ms`)
        runEntityLinkingSafe('hubspot')
        notifyDashboardChanged()
        return { success: true }
      } catch (err: any) {
        console.error(`[sync] hubspot: run failed after ${Date.now() - runStart}ms — ${err.message}`)
        return { success: false, error: err.message }
      }
    }

    ipcMain.handle('hubspot:sync', () => runHubSpotSync('manual-ipc'))

    // Auto-sync HubSpot on app start if connected
    setTimeout(() => {
      if (getCredential('hubspot')) {
        runHubSpotSync('auto-startup').catch((err) => console.error('[sync] hubspot auto-sync failed:', err.message))
      }
    }, 3000)

    // Daily HubSpot sync timer
    setInterval(() => {
      if (getCredential('hubspot')) {
        runHubSpotSync('auto-daily').catch((err) => console.error('[sync] hubspot daily sync failed:', err.message))
      }
    }, 24 * 60 * 60 * 1000)

    async function runServiceM8Sync(trigger: string = 'unknown'): Promise<{ success: boolean; error?: string }> {
      const apiKey = getCredential('servicem8')
      if (!apiKey) {
        console.log(`[sync] servicem8: skipped (${trigger}) — no credentials stored`)
        return { success: false, error: 'ServiceM8 not connected' }
      }

      console.log(`[sync] servicem8: run begin (trigger=${trigger})`)
      const runStart = Date.now()

      const result = await runServiceM8SyncPipeline({
        db,
        apiKey,
        onProgress: notifySyncStatus,
        // When the first-run activities backfill finishes in the background,
        // nudge the dashboard so widgets re-query against the populated table.
        onBackfillStarted: (promise) => {
          promise.then(() => notifyDashboardChanged()).catch(() => {})
        }
      })

      if (result.success) {
        console.log(
          `[sync] servicem8: pipeline complete in ${Date.now() - runStart}ms ` +
          `(activities ${result.activitiesRanInline ? 'inline' : 'running in background'})`
        )

        // Refresh invoices_unified against the current preference before we
        // notify the UI — so any dashboard widget querying the view on
        // 'dashboard:changed' sees the post-sync state.
        const currentChoice = getInvoiceSourceOfTruth(db)
        rebuildInvoicesUnifiedView(db, currentChoice)

        // If conflicts exist AND the user hasn't made a choice yet, prompt
        // them. One prompt per app run is enough — we check on every sync
        // because new invoices can introduce new conflicts.
        if (currentChoice === null) {
          const conflicts = detectInvoiceConflicts(db)
          if (conflicts.length > 0) {
            console.log(`[sync] servicem8: ${conflicts.length} invoice conflict(s) detected — prompting user`)
            for (const win of BrowserWindow.getAllWindows()) {
              win.webContents.send('app:needs-invoice-source-decision', { conflicts })
            }
          }
        }

        runEntityLinkingSafe('servicem8')
        notifyDashboardChanged()
        return { success: true }
      }
      console.error(`[sync] servicem8: pipeline failed after ${Date.now() - runStart}ms — ${result.error}`)
      return { success: false, error: result.error }
    }

    ipcMain.handle('servicem8:sync', () => runServiceM8Sync('manual-ipc'))

    // Force a FULL sync for a given provider. We delete the provider's
    // `sync_log` rows first so `getLastSuccessfulSync` returns null and the
    // sync engine skips the `If-Modified-Since` / incremental path — every
    // record comes back down from the API, not just the ones modified since
    // the last successful run. This is the UI-triggered version of the
    // "incremental filter hiding archived contacts" class of bug where a
    // correct server-side fix (e.g. includeArchived=true) has no effect
    // because the incremental timestamp keeps the filtered set empty.
    //
    // Notes:
    //   - We only touch sync_log; contacts/invoices/etc. are left alone.
    //     Upserts on the next full sync will reconcile them naturally.
    //   - If a sync for the same provider is already in flight, a second
    //     one will run in parallel. The sync engine uses upserts, so the
    //     worst case is duplicate work, not data corruption.
    ipcMain.handle('sync:force-full', async (_event, service: string) => {
      const runners: Record<string, (trigger: string) => Promise<{ success: boolean; error?: string }>> = {
        xero: runXeroSync,
        hubspot: runHubSpotSync,
        servicem8: runServiceM8Sync
      }
      const run = runners[service]
      if (!run) {
        return { success: false, error: `Unknown service: ${service}` }
      }

      const deleted = db.prepare(`DELETE FROM sync_log WHERE service = ?`).run(service)
      console.log(`[sync] ${service}: force-full requested — cleared ${deleted.changes} sync_log row(s)`)

      return run('manual-force-full')
    })

    // Credential save + post-save auto-sync. Previously credentials:save only
    // persisted the key; users had to restart the app (or wait for the daily
    // timer) before any sync ran. Now we fire-and-forget the matching sync
    // pipeline so a freshly-entered key starts pulling data immediately. The
    // UI already subscribes to 'sync:status', so the spinner shows up on its
    // own. Errors are logged but don't block the save response.
    ipcMain.handle('credentials:save', async (_event, service: string, key: string) => {
      try {
        saveCredential(service, key)
      } catch {
        return { success: false }
      }

      if (service === 'servicem8') {
        runServiceM8Sync('credentials-saved').catch((err) =>
          console.error('[sync] servicem8 post-save sync failed:', err.message)
        )
      } else if (service === 'hubspot') {
        runHubSpotSync('credentials-saved').catch((err) =>
          console.error('[sync] hubspot post-save sync failed:', err.message)
        )
      }
      // Note: xero's credential path is xero:connect (OAuth), not credentials:save.

      return { success: true }
    })

    // Xero OAuth: on successful connect, kick off the initial sync so the user
    // doesn't have to wait for next app start or the daily timer.
    ipcMain.handle('xero:connect', async () => {
      console.log('[xero:connect] IPC handler invoked')
      const result = await xeroOAuthFlow()
      console.log(`[xero:connect] flow result: ${JSON.stringify(result)}`)
      if (result.success) {
        runXeroSync('oauth-connected').catch((err) =>
          console.error('[sync] xero post-connect sync failed:', err.message)
        )
      }
      return result
    })

    // Source-of-truth APIs. Renderer modal invokes `app:set-invoice-source`
    // with 'xero' or 'servicem8'; we persist + rebuild the view + nudge the
    // dashboard so downstream widgets re-render.
    ipcMain.handle('app:get-invoice-source', () => getInvoiceSourceOfTruth(db))
    ipcMain.handle('app:set-invoice-source', (_evt, choice: InvoiceSource) => {
      if (choice !== 'xero' && choice !== 'servicem8') {
        return { success: false, error: `Invalid choice: ${choice}` }
      }
      setInvoiceSourceOfTruth(db, choice)
      notifyDashboardChanged()
      return { success: true }
    })

    // Auto-sync ServiceM8 on app start if an API key is present. 4s delay so
    // we stagger after Xero (2s) and HubSpot (3s) on cold start.
    setTimeout(() => {
      if (getCredential('servicem8')) {
        runServiceM8Sync('auto-startup').catch((err) => console.error('[sync] servicem8 auto-sync failed:', err.message))
      }
    }, 4000)

    // Daily ServiceM8 sync timer
    setInterval(() => {
      if (getCredential('servicem8')) {
        runServiceM8Sync('auto-daily').catch((err) => console.error('[sync] servicem8 daily sync failed:', err.message))
      }
    }, 24 * 60 * 60 * 1000)

    ipcMain.handle('dashboard:run-query', async (_event, queryName: string) => {
      const { readFileSync, existsSync } = require('fs')
      const { join } = require('path')
      const sqlPath = join(dataDir, 'skills', `${queryName}.sql`)
      const startedAt = performance.now()
      console.log(`[dashboard] run-query: ${queryName} -> ${sqlPath}`)
      if (!existsSync(sqlPath)) {
        console.log(`[dashboard] SQL file not found: ${sqlPath}`)
        return { error: `Query "${queryName}" not found` }
      }
      const sql = readFileSync(sqlPath, 'utf-8')
      try {
        const rows = db.prepare(sql).all()
        const elapsed = (performance.now() - startedAt).toFixed(0)
        console.log(`[dashboard] ${queryName}: ${rows.length} rows in ${elapsed}ms`)
        return { data: rows }
      } catch (err: any) {
        const elapsed = (performance.now() - startedAt).toFixed(0)
        console.log(`[dashboard] ${queryName} error in ${elapsed}ms: ${err.message}`)
        return { error: err.message }
      }
    })

    ipcMain.handle('queries:clear-preview', async () => {
      const skillsDir = join(dataDir, 'skills')
      return countClearable(db, skillsDir)
    })

    ipcMain.handle('queries:clear-all', async () => {
      const skillsDir = join(dataDir, 'skills')
      const skillMdPath = join(dataDir, 'SKILL.md')
      const startedAt = performance.now()
      const result = clearAllQueries(db, skillsDir, skillMdPath)
      const elapsed = (performance.now() - startedAt).toFixed(0)
      console.log(
        `[queries] clear-all: removed ${result.deletedQueries} queries + ${result.deletedComponents} components in ${elapsed}ms`
      )
      notifyDashboardChanged()
      return result
    })
  }
}

async function xeroOAuthFlow(): Promise<{ success: boolean; error?: string }> {
  console.log('[xero:oauth] ── starting connection flow ──')
  console.log(`[xero:oauth] mock mode: ${getMockMode()}`)
  console.log(`[xero:oauth] XERO_IDENTITY_BASE: ${XERO_IDENTITY_BASE}`)
  console.log(`[xero:oauth] XERO_API_BASE:     ${XERO_API_BASE}`)

  const clientId = getXeroClientId()
  if (!clientId) {
    console.error('[xero:oauth] aborting — no Xero Client ID configured')
    return { success: false, error: 'Xero Client ID not set — enter it in Settings' }
  }
  console.log(`[xero:oauth] client ID present (length=${clientId.length})`)

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')

  // Assigned only inside the Promise executor below. With a `= null`
  // initializer, TS's flow analysis narrows `server` to `null` in the outer
  // catch block (closure assignments don't propagate out), making
  // `server?.close()` fail. The definite-assignment assertion keeps the
  // declared type; `?.` still guards the genuinely-unassigned case at runtime.
  let server!: Server | null

  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        console.error('[xero:oauth] callback timed out after 120s — no redirect received')
        server?.close()
        reject(new Error('OAuth timed out'))
      }, 120_000)

      server = createServer((req, res) => {
        const url = new URL(req.url!, 'http://localhost:3000')
        console.log(`[xero:oauth] callback server hit: ${req.method} ${url.pathname}`)
        if (url.pathname !== '/callback') {
          res.writeHead(404)
          res.end()
          return
        }

        const returnedState = url.searchParams.get('state')
        const authCode = url.searchParams.get('code')

        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<html><body><h2>Connected! You can close this window.</h2></body></html>')

        clearTimeout(timeout)
        server?.close()

        if (returnedState !== state) {
          console.error('[xero:oauth] state mismatch — possible CSRF or stale callback')
          reject(new Error('State mismatch'))
          return
        }
        if (!authCode) {
          console.error('[xero:oauth] callback had no auth code (user may have denied access)')
          reject(new Error('No auth code received'))
          return
        }

        console.log('[xero:oauth] auth code received from callback')
        resolve(authCode)
      })

      server.on('error', (err) => {
        console.error(`[xero:oauth] callback server error — ${describeError(err)}`)
        clearTimeout(timeout)
        reject(err)
      })

      server.listen(3000, () => {
        console.log('[xero:oauth] callback server listening on http://localhost:3000')
        const authUrl = new URL('https://login.xero.com/identity/connect/authorize')
        authUrl.searchParams.set('response_type', 'code')
        authUrl.searchParams.set('client_id', clientId)
        authUrl.searchParams.set('redirect_uri', 'http://localhost:3000/callback')
        authUrl.searchParams.set('scope', 'openid profile email offline_access accounting.contacts.read accounting.invoices.read')
        authUrl.searchParams.set('code_challenge', challenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')
        authUrl.searchParams.set('state', state)

        console.log(`[xero:oauth] opening browser to: ${authUrl.origin}${authUrl.pathname}`)
        shell.openExternal(authUrl.toString())
      })
    })

    // Exchange code for tokens
    console.log(`[xero:oauth] POST ${XERO_IDENTITY_BASE}/connect/token (code→token exchange)`)
    const tokenResponse = await fetch(`${XERO_IDENTITY_BASE}/connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'http://localhost:3000/callback',
        code_verifier: verifier,
        client_id: clientId
      }).toString()
    })

    console.log(`[xero:oauth] token endpoint responded: ${tokenResponse.status} ${tokenResponse.statusText}`)
    if (!tokenResponse.ok) {
      const body = await tokenResponse.text().catch(() => '<unreadable body>')
      console.error(`[xero:oauth] token exchange failed — HTTP ${tokenResponse.status}: ${body}`)
      return { success: false, error: 'Token exchange failed' }
    }

    const tokens = await tokenResponse.json()
    console.log(`[xero:oauth] tokens received (access_token length=${tokens.access_token?.length ?? 0}, has refresh=${!!tokens.refresh_token})`)

    // Fetch tenant ID
    console.log(`[xero:oauth] GET ${XERO_API_BASE}/connections (fetch tenant ID)`)
    const connectionsResponse = await fetch(`${XERO_API_BASE}/connections`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` }
    })

    console.log(`[xero:oauth] connections endpoint responded: ${connectionsResponse.status} ${connectionsResponse.statusText}`)
    if (!connectionsResponse.ok) {
      const body = await connectionsResponse.text().catch(() => '<unreadable body>')
      console.error(`[xero:oauth] connections fetch failed — HTTP ${connectionsResponse.status}: ${body}`)
      return { success: false, error: 'Failed to fetch Xero organizations' }
    }

    const connections = await connectionsResponse.json()
    if (!connections.length) {
      console.error('[xero:oauth] connections list is empty — no orgs authorized for this Xero login')
      return { success: false, error: 'No Xero organizations found' }
    }

    saveCredential('xero_access_token', tokens.access_token)
    saveCredential('xero_refresh_token', tokens.refresh_token)
    saveCredential('xero_tenant_id', connections[0].tenantId)

    console.log(`[xero:oauth] ✓ connected — tenant=${connections[0].tenantId} (${connections[0].tenantName ?? 'unnamed'})`)
    return { success: true }
  } catch (err: any) {
    server?.close()
    console.error(`[xero:oauth] ✗ FLOW FAILED — ${describeError(err)}`)
    console.error('[xero:oauth] raw error object:', err)
    // Surface the unwrapped cause (e.g. ECONNREFUSED) instead of the opaque
    // "fetch failed" so the failure is diagnosable from the UI too.
    return { success: false, error: describeError(err) }
  }
}
