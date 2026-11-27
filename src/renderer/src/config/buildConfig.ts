import rawConfig from '../../../../build.config.json'
import { SERVICES, resolveVisibleServices, type ServiceConfig } from './services'

interface BuildConfig {
  enabledApis: string[]
  showMockMode: boolean
}

const config = rawConfig as BuildConfig

export const showMockMode: boolean = config.showMockMode

export const visibleServices: ServiceConfig[] = resolveVisibleServices(
  SERVICES,
  config.enabledApis
)
