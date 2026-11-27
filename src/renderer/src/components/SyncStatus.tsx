import { useState, useEffect } from 'react'

interface SyncState {
  service: string
  entity: string
  status: 'syncing' | 'done' | 'error'
}

export default function SyncStatus() {
  const [syncState, setSyncState] = useState<SyncState | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)

  useEffect(() => {
    const cleanup = window.api.onSyncStatus((event) => {
      if (event.status === 'syncing') {
        setSyncState(event)
        setLastError(null)
      } else if (event.status === 'done') {
        setSyncState(null)
      } else if (event.status === 'error') {
        setSyncState(null)
        setLastError(`${event.service} ${event.entity} sync failed`)
        // Clear error after 8 seconds
        setTimeout(() => setLastError(null), 8000)
      }
    })
    return cleanup
  }, [])

  if (syncState) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-text-muted">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
        <span>
          Syncing {syncState.service} {syncState.entity}
          <span className="inline-flex gap-0.5 ml-0.5">
            <span className="animate-bounce [animation-delay:0ms]">.</span>
            <span className="animate-bounce [animation-delay:150ms]">.</span>
            <span className="animate-bounce [animation-delay:300ms]">.</span>
          </span>
        </span>
      </div>
    )
  }

  if (lastError) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-danger" title={lastError}>
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-danger" />
        <span>Sync failed</span>
      </div>
    )
  }

  return null
}
