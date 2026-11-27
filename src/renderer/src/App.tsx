import { useState } from 'react'
import { Button } from '@/components/ui/button'
import Dashboard from './components/Dashboard'
import Chat from './components/Chat'
import SettingsDialog from './components/SettingsDialog'
import SyncStatus from './components/SyncStatus'

export default function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)

  return (
    <div className="flex h-screen flex-col bg-background font-sans">
      {/* Top bar */}
      <header className="flex items-center justify-between border-b border-card-border bg-card px-6 py-1.5">
        <h1 className="text-lg font-bold tracking-tight text-text-primary">
          Business Insights
        </h1>
        <div className="flex items-center gap-3">
          <SyncStatus />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(true)}
            className="text-text-secondary hover:text-text-primary h-8 w-8 p-0"
          >
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          </Button>
        </div>
      </header>

      {/* Two-pane content */}
      <div className="flex flex-1 overflow-hidden">
        <main className="flex-[3] min-w-0 overflow-y-auto custom-scrollbar">
          <Dashboard />
        </main>
        <aside className="flex-1 border-l border-card-border bg-card overflow-hidden" style={{ minWidth: 280 }}>
          <Chat />
        </aside>
      </div>

      {/* Settings modal */}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  )
}
