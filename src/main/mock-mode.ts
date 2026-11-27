// Mock-mode bootstrap. Imported as the very first thing from src/main/index.ts
// so that env vars are set BEFORE any module that captures them at load time
// (notably src/main/api-bases.ts) is evaluated.
//
// IMPORTANT: this runs before Electron's `app` module is initialised, so we
// can't use `app.getPath('userData')` here. The userData path is computed
// from the OS conventions and the app name (matches what Electron would do).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { homedir, platform } from 'os'

const APP_NAME = 'business-insights'

const MOCK_BASES = {
  XERO_API_BASE: 'http://localhost:4747/xero',
  XERO_IDENTITY_BASE: 'http://localhost:4747/xero',
  SERVICEM8_API_BASE: 'http://localhost:4747/servicem8'
}

function userDataDir(): string {
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', APP_NAME)
  }
  if (platform() === 'win32') {
    return join(process.env.APPDATA ?? homedir(), APP_NAME)
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), APP_NAME)
}

function mockModeFilePath(): string {
  return join(userDataDir(), 'mock-mode.json')
}

export function getMockMode(): boolean {
  const path = mockModeFilePath()
  if (!existsSync(path)) return false
  try {
    return JSON.parse(readFileSync(path, 'utf8')).enabled === true
  } catch {
    return false
  }
}

export function setMockMode(enabled: boolean): void {
  const path = mockModeFilePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ enabled }))
}

function applyMockModeEnv(): void {
  if (!getMockMode()) return
  for (const [k, v] of Object.entries(MOCK_BASES)) {
    if (!process.env[k]) process.env[k] = v
  }
}

// Side-effect on import — see header comment.
applyMockModeEnv()
