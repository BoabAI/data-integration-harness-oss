import { useState, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { visibleServices, showMockMode } from '@/config/buildConfig'
import type { ApiId } from '@/config/services'

type ConnectionStatus = 'connected' | 'invalid' | 'not_connected' | 'checking'

interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export default function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus>>({})
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [clearPreview, setClearPreview] = useState<{ queries: number; components: number } | null>(null)
  const [clearing, setClearing] = useState(false)
  const [clearResult, setClearResult] = useState<string | null>(null)
  const [mockMode, setMockModeState] = useState<boolean | null>(null)

  const toggleMockMode = async () => {
    if (mockMode === null) return
    const next = !mockMode
    const ok = window.confirm(
      next
        ? 'Enable mock mode? The app will quit; in dev re-run `npm run dev`. In prod it auto-restarts. Mock server must be running (`npm run mock:server`).'
        : 'Disable mock mode? The app will quit; restart manually in dev. Stored credentials are unchanged.'
    )
    if (!ok) return
    await window.api.setMockMode(next)
  }

  const openClearConfirm = async () => {
    setClearResult(null)
    const preview = await window.api.getClearQueriesPreview()
    setClearPreview(preview)
    setClearConfirmOpen(true)
  }

  const confirmClearAll = async () => {
    setClearing(true)
    try {
      const r = await window.api.clearAllQueries()
      const qWord = r.deletedQueries === 1 ? 'query' : 'queries'
      const cWord = r.deletedComponents === 1 ? 'dashboard component' : 'dashboard components'
      setClearResult(`Cleared ${r.deletedQueries} ${qWord} and ${r.deletedComponents} ${cWord}.`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown error'
      setClearResult(`Failed to clear: ${msg}`)
    } finally {
      setClearing(false)
      setClearConfirmOpen(false)
    }
  }

  useEffect(() => {
    if (!open) return

    window.api.getMockMode().then((r: { enabled: boolean }) => setMockModeState(r.enabled)).catch(() => setMockModeState(false))

    const initial: Record<string, ConnectionStatus> = {}
    visibleServices.forEach(s => { initial[s.id] = 'checking' })
    setStatuses(initial)

    visibleServices.forEach(service => {
      window.api.validateCredential(service.id).then(result => {
        setStatuses(prev => ({
          ...prev,
          [service.id]: result.valid ? 'connected' : 'not_connected'
        }))
      }).catch(() => {
        setStatuses(prev => ({ ...prev, [service.id]: 'not_connected' }))
      })
    })
  }, [open])

  const updateStatus = (serviceId: string, status: ConnectionStatus) => {
    setStatuses(prev => ({ ...prev, [serviceId]: status }))
  }

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>API Connections</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 mt-2">
          {showMockMode && (
            <div className="rounded-lg border border-card-border p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-medium">Mock mode</h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    Route Xero and ServiceM8 calls to the local mock server (port 4747) for testing without live trial credentials. Restarts the app on toggle.
                  </p>
                  {mockMode && (
                    <p className="text-xs text-amber-600 mt-1">
                      Mock mode is ON — using fake credentials and seeded data.
                    </p>
                  )}
                </div>
                <Button
                  variant={mockMode ? 'destructive' : 'outline'}
                  size="sm"
                  onClick={toggleMockMode}
                  disabled={mockMode === null}
                >
                  {mockMode === null ? '...' : mockMode ? 'Disable' : 'Enable'}
                </Button>
              </div>
            </div>
          )}
          {visibleServices.map(service => (
            <div
              key={service.id}
              className="rounded-lg border border-card-border p-4"
            >
              <div className="flex items-center justify-between mb-2">
                <div>
                  <span className="font-semibold text-sm text-text-primary">{service.name}</span>
                  <p className="text-xs text-text-muted mt-0.5">{service.description}</p>
                </div>
                <StatusBadge status={statuses[service.id] ?? 'checking'} />
              </div>
              {service.authType === 'oauth' ? (
                <XeroOAuthConnect
                  status={statuses[service.id] ?? 'checking'}
                  onStatusChange={(s) => updateStatus(service.id, s)}
                />
              ) : (
                <FieldInput
                  serviceId={service.id}
                  label={service.credentialLabel!}
                  onStatusChange={(s) => updateStatus(service.id, s)}
                />
              )}
              <ForceFullSyncButton
                serviceId={service.id}
                status={statuses[service.id] ?? 'checking'}
              />
            </div>
          ))}
          <div className="rounded-lg border border-card-border p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-medium">Saved queries</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Permanently remove every saved query and any dashboard component that depends on them.
                </p>
              </div>
              <Button variant="destructive" size="sm" onClick={openClearConfirm}>
                Clear all
              </Button>
            </div>
            {clearResult && (
              <p className="text-xs text-muted-foreground mt-3">{clearResult}</p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={clearConfirmOpen} onOpenChange={setClearConfirmOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Clear all saved queries?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          This will permanently delete {clearPreview?.queries ?? 0} saved {clearPreview?.queries === 1 ? 'query' : 'queries'} and{' '}
          {clearPreview?.components ?? 0} dashboard {clearPreview?.components === 1 ? 'component' : 'components'} that depend on them.
          This cannot be undone.
        </p>
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={() => setClearConfirmOpen(false)} disabled={clearing}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirmClearAll} disabled={clearing}>
            {clearing ? 'Clearing...' : 'Yes, clear everything'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </>
  )
}

function StatusBadge({ status }: { status: ConnectionStatus }) {
  if (status === 'checking') return <Badge variant="secondary">Checking...</Badge>
  if (status === 'connected') return <Badge className="bg-green-50 text-green-700 border-green-200">Connected</Badge>
  if (status === 'invalid') return <Badge variant="destructive">Failed</Badge>
  if (status === 'not_connected') return <Badge variant="outline">Not connected</Badge>
  return null
}

function XeroOAuthConnect({
  status,
  onStatusChange
}: {
  status: ConnectionStatus
  onStatusChange: (status: ConnectionStatus) => void
}) {
  const [clientId, setClientId] = useState('')
  const [clientIdSaved, setClientIdSaved] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Check if client ID is already saved
  useEffect(() => {
    window.api.getCredential('xero_client_id').then(val => {
      if (val) setClientIdSaved(true)
    })
  }, [])

  const handleSaveClientId = async () => {
    if (!clientId.trim()) return
    try {
      await window.api.saveCredential('xero_client_id', clientId.trim())
      setClientIdSaved(true)
      setClientId('')
    } catch {
      setError('Failed to save Client ID')
    }
  }

  const handleConnect = async () => {
    setConnecting(true)
    setError(null)
    try {
      const result = await window.api.connectXero()
      if (result.success) {
        onStatusChange('connected')
      } else {
        setError(result.error ?? 'Connection failed')
        onStatusChange('invalid')
      }
    } catch {
      setError('Connection failed')
      onStatusChange('invalid')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {!clientIdSaved ? (
        <div className="flex gap-2">
          <Input
            type="password"
            placeholder="Xero Client ID"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            className="flex-1"
          />
          <Button
            onClick={handleSaveClientId}
            disabled={!clientId.trim()}
            size="sm"
          >
            Save
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-muted">Client ID saved</span>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-6 px-2"
            onClick={() => setClientIdSaved(false)}
          >
            Change
          </Button>
        </div>
      )}
      <Button
        onClick={handleConnect}
        disabled={connecting || status === 'connected' || !clientIdSaved}
        size="sm"
      >
        {connecting ? 'Connecting...' : status === 'connected' ? 'Connected' : 'Connect Xero'}
      </Button>
      {error && <p className="text-xs text-danger mt-2">{error}</p>}
    </div>
  )
}

// Per-provider "Force full resync" control. Sits underneath the connect/auth
// block on every provider card. Clearing sync_log on the main process side is
// cheap — the real work is the sync run itself, which can take tens of
// seconds — so we show a running state until the IPC resolves rather than
// trying to thread live progress through here. The existing 'sync:status'
// stream in SyncStatus.tsx already surfaces per-entity progress to the user.
function ForceFullSyncButton({
  serviceId,
  status
}: {
  serviceId: ApiId
  status: ConnectionStatus
}) {
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)

  const disabled = running || status !== 'connected'

  const handleClick = async () => {
    setRunning(true)
    setResult(null)
    try {
      const res = await window.api.forceFullSync(serviceId)
      if (res.success) {
        setResult({ ok: true, message: 'Full resync complete' })
      } else {
        setResult({ ok: false, message: res.error ?? 'Sync failed' })
      }
    } catch (err: any) {
      setResult({ ok: false, message: err?.message ?? 'Sync failed' })
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="flex flex-col gap-1 mt-2">
      <Button
        onClick={handleClick}
        disabled={disabled}
        variant="outline"
        size="sm"
        title={
          status !== 'connected'
            ? 'Connect this service before forcing a full resync'
            : 'Clear the incremental sync cursor and refetch every record'
        }
      >
        {running ? 'Resyncing...' : 'Force full resync'}
      </Button>
      {result && (
        <p className={`text-xs ${result.ok ? 'text-text-muted' : 'text-danger'}`}>
          {result.message}
        </p>
      )}
    </div>
  )
}

function FieldInput({
  serviceId,
  label,
  onStatusChange
}: {
  serviceId: string
  label: string
  onStatusChange: (status: ConnectionStatus) => void
}) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSave = async () => {
    if (!value.trim()) return
    setSaving(true)
    setError(null)
    try {
      await window.api.saveCredential(serviceId, value.trim())
      const validation = await window.api.validateCredential(serviceId)
      if (validation.valid) {
        onStatusChange('connected')
        setValue('')
      } else {
        setError(validation.error ?? 'Invalid token')
        onStatusChange('invalid')
      }
    } catch {
      setError('Failed to save')
      onStatusChange('invalid')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Input
          type="password"
          placeholder={label}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="flex-1"
        />
        <Button
          onClick={handleSave}
          disabled={saving || !value.trim()}
          size="sm"
        >
          {saving ? 'Saving...' : 'Save'}
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}
