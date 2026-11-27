import { accessSync, constants } from 'fs'
import { execFile } from 'child_process'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/**
 * Known on-disk locations for the Claude Code CLI, in priority order.
 *
 * A GUI app launched from Finder/Dock inherits macOS's restricted PATH
 * (`/usr/bin:/bin:/usr/sbin:/sbin`), which excludes `~/.local/bin` — so
 * relying on `which claude` alone fails for the native installer. We probe
 * these locations directly instead.
 */
export function candidateClaudePaths(home: string): string[] {
  return [
    join(home, '.local', 'bin', 'claude'), // current native installer
    join(home, '.claude', 'local', 'claude'), // legacy local install
    '/opt/homebrew/bin/claude', // Homebrew (Apple Silicon)
    '/usr/local/bin/claude' // Homebrew (Intel) / npm global
  ]
}

/** Return the first candidate the predicate accepts, or null if none match. */
export function pickExecutable(
  candidates: string[],
  isExecutable: (path: string) => boolean
): string | null {
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve an absolute path to the `claude` executable.
 *
 * Probes known install locations first, then falls back to `which claude`
 * (in case it lives somewhere unusual but on PATH), and finally to the bare
 * string `'claude'` so callers always get something to spawn.
 */
export async function resolveClaudePath(): Promise<string> {
  const fromDisk = pickExecutable(candidateClaudePaths(homedir()), isExecutableFile)
  if (fromDisk) return fromDisk

  try {
    const { stdout } = await execFileAsync('which', ['claude'])
    const path = stdout.trim()
    if (path) return path
  } catch {
    // `which` not found or `claude` not on PATH — fall through
  }

  return 'claude'
}
