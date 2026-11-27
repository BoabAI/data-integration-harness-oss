interface ElectronAPI {
  saveCredential: (service: string, key: string) => Promise<{ success: boolean }>
  getCredential: (service: string) => Promise<string | null>
  validateCredential: (service: string) => Promise<{ valid: boolean; error?: string }>
  connectXero: () => Promise<{ success: boolean; error?: string }>
  syncXero: () => Promise<{ success: boolean; error?: string }>
  forceFullSync: (service: 'xero' | 'hubspot' | 'servicem8') => Promise<{ success: boolean; error?: string }>
  onSyncStatus: (callback: (status: { service: string; entity: string; status: 'syncing' | 'done' | 'error' }) => void) => () => void
  askAI: (question: string) => Promise<{ success: boolean; response?: string; error?: string }>
  onAIChunk: (callback: (chunk: { text: string; type: 'thinking' | 'text' | 'tool_use' }) => void) => () => void
  checkAIAuth: () => Promise<boolean>
  getDashboardComponents: () => Promise<DashboardComponent[]>
  runDashboardQuery: (queryName: string) => Promise<{ data?: any[]; error?: string }>
  onDashboardChanged: (callback: () => void) => () => void
  getClearQueriesPreview: () => Promise<{ queries: number; components: number }>
  clearAllQueries: () => Promise<{ deletedQueries: number; deletedComponents: number }>
  getMockMode: () => Promise<{ enabled: boolean }>
  setMockMode: (enabled: boolean) => Promise<{ success: boolean }>
}

declare global {
  interface DashboardComponent {
    id: number
    type: 'number_box' | 'bar_chart' | 'line_chart' | 'pie_chart' | 'table'
    title: string
    query_name: string
    config: string | null
    position: number
    size: 'small' | 'medium' | 'large'
    frequency: string
  }

  interface Window {
    api: ElectronAPI
  }
}

export {}
