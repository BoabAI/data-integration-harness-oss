import { contextBridge, ipcRenderer } from 'electron'

const api = {
  saveCredential: (service: string, key: string) =>
    ipcRenderer.invoke('credentials:save', service, key),
  getCredential: (service: string) =>
    ipcRenderer.invoke('credentials:get', service),
  validateCredential: (service: string) =>
    ipcRenderer.invoke('credentials:validate', service),
  connectXero: () =>
    ipcRenderer.invoke('xero:connect'),
  syncXero: () =>
    ipcRenderer.invoke('xero:sync'),
  syncHubSpot: () =>
    ipcRenderer.invoke('hubspot:sync'),
  syncServiceM8: () =>
    ipcRenderer.invoke('servicem8:sync'),
  // Force a full resync for a given provider: clears the provider's sync_log
  // (so the sync engine drops its incremental `If-Modified-Since` filter) and
  // re-runs the pipeline. Use this when a server-side filter (e.g. Xero's
  // includeArchived) has been fixed but rows are still missing because the
  // last-sync timestamp is gating what the API returns.
  forceFullSync: (service: 'xero' | 'hubspot' | 'servicem8') =>
    ipcRenderer.invoke('sync:force-full', service) as Promise<{ success: boolean; error?: string }>,
  getInvoiceSource: () =>
    ipcRenderer.invoke('app:get-invoice-source') as Promise<'xero' | 'servicem8' | null>,
  setInvoiceSource: (choice: 'xero' | 'servicem8') =>
    ipcRenderer.invoke('app:set-invoice-source', choice) as Promise<{ success: boolean; error?: string }>,
  onNeedsInvoiceSourceDecision: (
    callback: (payload: { conflicts: Array<{ invoice_number: string | null; servicem8_source_id: string; xero_source_id: string }> }) => void
  ) => {
    const listener = (_e: any, payload: any) => callback(payload)
    ipcRenderer.on('app:needs-invoice-source-decision', listener)
    return () => ipcRenderer.removeListener('app:needs-invoice-source-decision', listener)
  },
  onSyncStatus: (callback: (status: { service: string; entity: string; status: 'syncing' | 'done' | 'error' }) => void) => {
    const listener = (_event: any, status: { service: string; entity: string; status: 'syncing' | 'done' | 'error' }) => callback(status)
    ipcRenderer.on('sync:status', listener)
    return () => ipcRenderer.removeListener('sync:status', listener)
  },
  askAI: (question: string) =>
    ipcRenderer.invoke('ai:ask', question),
  onAIChunk: (callback: (chunk: { text: string; type: 'thinking' | 'text' | 'tool_use' }) => void) => {
    const listener = (_event: any, chunk: { text: string; type: 'thinking' | 'text' | 'tool_use' }) => callback(chunk)
    ipcRenderer.on('ai:chunk', listener)
    return () => ipcRenderer.removeListener('ai:chunk', listener)
  },
  checkAIAuth: () =>
    ipcRenderer.invoke('ai:check-auth'),
  getDashboardComponents: () =>
    ipcRenderer.invoke('dashboard:get-components'),
  runDashboardQuery: (queryName: string) =>
    ipcRenderer.invoke('dashboard:run-query', queryName),
  onDashboardChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('dashboard:changed', listener)
    return () => ipcRenderer.removeListener('dashboard:changed', listener)
  },
  getClearQueriesPreview: (): Promise<{ queries: number; components: number }> =>
    ipcRenderer.invoke('queries:clear-preview'),
  clearAllQueries: (): Promise<{ deletedQueries: number; deletedComponents: number }> =>
    ipcRenderer.invoke('queries:clear-all'),
  getMockMode: (): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('mock-mode:get'),
  setMockMode: (enabled: boolean): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('mock-mode:set', enabled)
}

contextBridge.exposeInMainWorld('api', api)
