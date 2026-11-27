// Must be the first import — sets API base URL env vars before any module
// that captures them at load time (api-bases.ts) is evaluated.
import './mock-mode'
import { app, BrowserWindow, dialog } from 'electron'
import { join } from 'path'
import icon from '../../resources/icon.png?asset'
import { initCredentialStore } from './credentials'
import { registerIpcHandlers } from './ipc/handlers'
import { openDatabase, initializeSchema } from './db'

// Suppress EPIPE errors on stdout/stderr — happens when launched from a
// terminal whose pipe has closed (e.g. Claude Code's Electron environment).
process.stdout?.on?.('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') return
  throw err
})
process.stderr?.on?.('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') return
  throw err
})

// Set the app name explicitly so the macOS dock tooltip reads "Business
// Insights" instead of "Electron". Packaged builds pick this up from
// productName in electron-builder.yml, but in dev the app runs as the
// generic Electron binary. Must run before app.whenReady() and before any
// app.getPath('userData') call so the userData path stays consistent.
app.setName('Business Insights')

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
    // In dev (electron-vite dev), auto-open DevTools so console logs like
    // [dashboard] query-done timings are immediately visible.
    mainWindow.webContents.openDevTools({ mode: 'right' })
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  try {
    // In dev the app runs as the generic Electron binary, so override the
    // dock icon. Packaged builds get the icon baked into the bundle by
    // electron-builder, and resources/ is not shipped at runtime.
    if (process.platform === 'darwin' && process.env.ELECTRON_RENDERER_URL) {
      app.dock?.setIcon(icon)
    }

    const userDataPath = app.getPath('userData')
    initCredentialStore(userDataPath)

    const db = openDatabase(join(userDataPath, 'data.db'))
    initializeSchema(db)

    registerIpcHandlers(db)
    createWindow()
  } catch (err) {
    dialog.showErrorBox('Startup Error', String(err))
    app.quit()
    return
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
