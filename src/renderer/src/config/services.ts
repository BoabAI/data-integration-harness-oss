export type ApiId = 'xero' | 'hubspot' | 'servicem8'

export interface ServiceConfig {
  id: ApiId
  name: string
  description: string
  authType: 'oauth' | 'api-key'
  credentialLabel?: string
}

export const SERVICES: ServiceConfig[] = [
  {
    id: 'xero',
    name: 'Xero',
    description: 'Accounting — invoices, contacts, payments',
    authType: 'oauth'
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    description: 'CRM — contacts, deals, pipeline',
    authType: 'api-key',
    credentialLabel: 'Private App Token'
  },
  {
    id: 'servicem8',
    name: 'ServiceM8',
    description: 'Field service — jobs, clients, materials',
    authType: 'api-key',
    credentialLabel: 'API Key'
  }
]

export function resolveVisibleServices(
  services: ServiceConfig[],
  enabledApis: string[]
): ServiceConfig[] {
  const knownIds = new Set<string>(services.map((s) => s.id))
  const unknown = enabledApis.filter((id) => !knownIds.has(id))
  if (unknown.length > 0) {
    console.warn(`build.config.json: ignoring unknown API id(s): ${unknown.join(', ')}`)
  }
  return services.filter((s) => enabledApis.includes(s.id))
}
