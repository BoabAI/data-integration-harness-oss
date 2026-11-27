import { safeStorage } from 'electron'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'

let credentialsPath: string

export function initCredentialStore(userDataPath: string): void {
  credentialsPath = join(userDataPath, 'credentials.enc')
}

function readStore(): Record<string, string> {
  if (!credentialsPath || !existsSync(credentialsPath)) return {}
  try {
    const encrypted = readFileSync(credentialsPath)
    const decrypted = safeStorage.decryptString(encrypted)
    return JSON.parse(decrypted)
  } catch {
    return {}
  }
}

function writeStore(store: Record<string, string>): void {
  const encrypted = safeStorage.encryptString(JSON.stringify(store))
  writeFileSync(credentialsPath, encrypted)
}

export function saveCredential(key: string, value: string): void {
  const store = readStore()
  store[key] = value
  writeStore(store)
}

export function getCredential(key: string): string | null {
  const store = readStore()
  return store[key] ?? null
}

export function deleteCredential(key: string): void {
  const store = readStore()
  delete store[key]
  writeStore(store)
}
