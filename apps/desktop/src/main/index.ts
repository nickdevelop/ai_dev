import { app, dialog, ipcMain, Menu } from 'electron'
import * as http from 'node:http'
import * as https from 'node:https'
import * as url from 'node:url'
import { LocalServiceManager } from './service-manager'
import { ConnectionStore } from './connection-store'
import { ShortcutStore } from './shortcut-store'
import { ProxyManager } from './proxy'
import { WindowManager } from './window-manager'
import {
  ConnectionActivity,
  ConnectionRuntimeInfo,
  ConnectionState,
  DesktopStatus,
  ShortcutConfig,
  TestConnectionResult,
} from '../shared/types'

let serviceManager: LocalServiceManager
let connectionStore: ConnectionStore
let shortcutStore: ShortcutStore
let proxyManager: ProxyManager
let windowManager: WindowManager

const connectionActivities = new Map<string, ConnectionActivity>()

const isSingleInstance = app.requestSingleInstanceLock()
if (!isSingleInstance) {
  app.quit()
  process.exit(0)
}

app.on('second-instance', () => {
  if (windowManager) {
    void windowManager.showMainWindow()
  }
})

function buildRuntimes(): Record<string, ConnectionRuntimeInfo> {
  const localStatus = serviceManager.getStatus()
  const runtimes: Record<string, ConnectionRuntimeInfo> = {}

  for (const conn of connectionStore.getConnections()) {
    const proxyPort = proxyManager ? proxyManager.getPort(conn.id) ?? undefined : undefined
    const loaded = windowManager ? windowManager.isConnectionViewLoaded(conn.id) : false
    const activity = connectionActivities.get(conn.id) ?? { runningSessions: 0, pendingInteractions: 0 }

    let state: ConnectionState = 'idle'
    let statusMessage: string | undefined = undefined

    if (conn.type === 'local') {
      if (localStatus.running) {
        state = 'connected'
      } else if (localStatus.error) {
        state = 'error'
        statusMessage = localStatus.error
      } else if (loaded || proxyPort) {
        state = 'connecting'
        statusMessage = '正在启动本地服务...'
      }
    } else if (loaded || proxyPort) {
      state = 'connected'
    }

    runtimes[conn.id] = {
      id: conn.id,
      state,
      loaded,
      ...(proxyPort ? { proxyPort } : {}),
      runningSessions: activity.runningSessions,
      pendingInteractions: activity.pendingInteractions,
      ...(statusMessage ? { statusMessage } : {}),
    }
  }

  return runtimes
}

function getDesktopStatus(selfConnectionId?: string): DesktopStatus {
  const activeConn = connectionStore.getActiveConnection()
  const effectiveSelfId =
    selfConnectionId && connectionStore.getRawConnection(selfConnectionId)
      ? selfConnectionId
      : activeConn.id
  const localStatus = serviceManager.getStatus()
  const runtimes = buildRuntimes()
  const selfRuntime = runtimes[effectiveSelfId]

  return {
    activeConnectionId: activeConn.id,
    selfConnectionId: effectiveSelfId,
    openConnectionIds: connectionStore.getOpenIds(),
    shortcutConnectionId: connectionStore.getShortcutConnectionId(),
    connectionState: selfRuntime?.state ?? 'idle',
    statusMessage: selfRuntime?.statusMessage,
    localService: localStatus,
    proxyPort: selfRuntime?.proxyPort ?? 0,
    runtimes,
  }
}

function refreshTrayMenu() {
  if (!windowManager || !connectionStore) return
  windowManager.updateTrayMenu(
    connectionStore.getConnections(),
    connectionStore.getActiveConnection().id,
  )
}

function broadcastStatus() {
  if (!windowManager) return
  refreshTrayMenu()
  for (const { webContents, connId } of windowManager.getAllWebContentsWithConnId()) {
    webContents.send('desktop:status-changed', getDesktopStatus(connId))
  }
}

async function ensureConnectionReady(connId: string): Promise<number> {
  const conn = connectionStore.getRawConnection(connId)
  if (!conn) {
    throw new Error(`Connection not found: ${connId}`)
  }

  if (conn.type === 'local') {
    try {
      await serviceManager.start()
    } catch (e: any) {
      console.error('[Main] Failed to start local service:', e?.message || e)
    }
  }

  const port = await proxyManager.ensureProxy(connId)
  broadcastStatus()
  return port
}

async function openAndActivateConnection(id: string, callerConnId?: string): Promise<DesktopStatus> {
  if (!connectionStore.openConnection(id)) {
    throw new Error(`Connection not found: ${id}`)
  }

  const port = await ensureConnectionReady(id)
  await windowManager.activateConnectionView(id, port)
  broadcastStatus()
  return getDesktopStatus(callerConnId || id)
}

async function closeAndCleanupConnection(id: string, callerConnId?: string): Promise<DesktopStatus> {
  const { closed, nextActiveId } = connectionStore.closeConnection(id)
  if (!closed) {
    return getDesktopStatus(callerConnId)
  }

  windowManager.closeConnectionView(id)
  await proxyManager.closeProxy(id)
  connectionActivities.delete(id)

  if (id === 'local' && windowManager.getQuickAssistantConnId() !== 'local') {
    try {
      await serviceManager.stop()
    } catch (e: any) {
      console.error('[Main] Failed to stop local service on close:', e?.message || e)
    }
  }

  const nextPort = await ensureConnectionReady(nextActiveId)
  await windowManager.activateConnectionView(nextActiveId, nextPort)
  broadcastStatus()
  return getDesktopStatus(callerConnId === id ? nextActiveId : callerConnId)
}

async function setShortcutConnection(id: string, callerConnId?: string): Promise<DesktopStatus> {
  if (connectionStore.setShortcutConnectionId(id)) {
    windowManager.resetQuickAssistantWindow()
    broadcastStatus()
  }
  return getDesktopStatus(callerConnId)
}

async function openShortcutQuickAssistant(): Promise<void> {
  const id = connectionStore.getShortcutConnectionId()
  const conn = connectionStore.getRawConnection(id) || connectionStore.getActiveConnection()
  const port = await ensureConnectionReady(conn.id)
  await windowManager.toggleQuickAssistantWindow(conn.id, conn.name, port)
  broadcastStatus()
}

async function testTargetHealth(targetUrl: string, _token?: string, allowInsecureTls?: boolean): Promise<TestConnectionResult> {
  const startTime = Date.now()
  try {
    const parsed = new url.URL(targetUrl)
    const isHttps = parsed.protocol === 'https:'
    const port = parsed.port ? parseInt(parsed.port, 10) : (isHttps ? 443 : 80)
    const client = isHttps ? https : http

    const basePath = parsed.pathname.replace(/\/+$/, '')
    const healthPath = (basePath ? basePath : '') + '/api/health'

    return new Promise<TestConnectionResult>((resolve) => {
      const req = client.request(
        {
          host: parsed.hostname,
          port,
          path: healthPath,
          method: 'GET',
          headers: { Host: `${parsed.hostname}:${port}` },
          rejectUnauthorized: !allowInsecureTls,
        },
        (res) => {
          let body = ''
          res.on('data', (chunk) => (body += chunk))
          res.on('end', () => {
            const latencyMs = Date.now() - startTime
            if (res.statusCode === 200) {
              let version = 'unknown'
              try {
                const parsedBody = JSON.parse(body)
                if (parsedBody.version) version = parsedBody.version
              } catch {}
              resolve({ ok: true, status: 200, latencyMs, version })
            } else {
              resolve({
                ok: false,
                status: res.statusCode,
                message: `HTTP ${res.statusCode}`,
                latencyMs,
              })
            }
          })
        },
      )

      req.on('error', (err) => {
        resolve({
          ok: false,
          message: err.message,
          latencyMs: Date.now() - startTime,
        })
      })

      req.setTimeout(5000, () => {
        req.destroy()
        resolve({
          ok: false,
          message: '连接超时（5秒）',
          latencyMs: Date.now() - startTime,
        })
      })

      req.end()
    })
  } catch (e: any) {
    return { ok: false, message: e.message, latencyMs: 0 }
  }
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-connections', () => {
    return connectionStore.getConnections()
  })

  ipcMain.handle('desktop:save-connection', async (_event, connection) => {
    const prev = connection?.id ? connectionStore.getRawConnection(connection.id) : null
    const saved = connectionStore.saveConnection(connection)
    const endpointChanged = Boolean(
      prev && (prev.url !== saved.url || Boolean(prev.allowInsecureTls) !== Boolean(saved.allowInsecureTls)),
    )

    if (endpointChanged && proxyManager.getPort(saved.id) !== null) {
      await proxyManager.restartProxy(saved.id)
      if (windowManager.isConnectionViewLoaded(saved.id)) {
        windowManager.reloadConnectionView(saved.id)
      }
    }

    broadcastStatus()
    return saved
  })

  ipcMain.handle('desktop:remove-connection', async (_event, id: string) => {
    if (id === 'local') return false
    const wasActive = connectionStore.getActiveConnection().id === id

    windowManager.closeConnectionView(id)
      await proxyManager.closeProxy(id)
    connectionActivities.delete(id)
    if (windowManager.getQuickAssistantConnId() === id) {
      windowManager.resetQuickAssistantWindow()
    }

    const ok = connectionStore.removeConnection(id)
    if (ok && wasActive) {
      const nextId = connectionStore.getActiveConnection().id
      const nextPort = await ensureConnectionReady(nextId)
      await windowManager.activateConnectionView(nextId, nextPort)
    }

    broadcastStatus()
    return ok
  })

  ipcMain.handle('desktop:switch-connection', async (event, id: string) => {
    const callerConnId = windowManager.getConnectionIdBySender(event.sender.id) || undefined
    return openAndActivateConnection(id, callerConnId)
  })

  ipcMain.handle('desktop:open-connection', async (event, id: string) => {
    const callerConnId = windowManager.getConnectionIdBySender(event.sender.id) || undefined
    return openAndActivateConnection(id, callerConnId)
  })

  ipcMain.handle('desktop:close-connection', async (event, id: string) => {
    const callerConnId = windowManager.getConnectionIdBySender(event.sender.id) || undefined
    return closeAndCleanupConnection(id, callerConnId)
  })

  ipcMain.handle('desktop:set-shortcut-connection', async (event, id: string) => {
    const callerConnId = windowManager.getConnectionIdBySender(event.sender.id) || undefined
    return setShortcutConnection(id, callerConnId)
  })

  ipcMain.on('desktop:report-activity', (event, activity: ConnectionActivity) => {
    const connId = windowManager.getConnectionIdBySender(event.sender.id)
    if (!connId) return
    connectionActivities.set(connId, {
      runningSessions: Math.max(0, Number(activity?.runningSessions) || 0),
      pendingInteractions: Math.max(0, Number(activity?.pendingInteractions) || 0),
    })
    broadcastStatus()
  })

  ipcMain.handle('desktop:get-status', (event) => {
    const callerConnId = windowManager.getConnectionIdBySender(event.sender.id) || undefined
    return getDesktopStatus(callerConnId)
  })

  ipcMain.handle('desktop:test-connection', (_event, testUrl, token, allowInsecureTls) => {
    return testTargetHealth(testUrl, token, allowInsecureTls)
  })

  ipcMain.handle('desktop:open-directory-dialog', async (_event, defaultPath) => {
    const mainWin = windowManager?.getMainWindow()
    if (!mainWin) return null
    const result = await dialog.showOpenDialog(mainWin, {
      title: '选择工作区目录',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })

  ipcMain.handle('desktop:get-shortcuts', () => {
    return shortcutStore.getShortcuts()
  })

  ipcMain.handle('desktop:save-shortcuts', (_event, config: ShortcutConfig) => {
    const result = windowManager.registerGlobalShortcuts(config)
    if (result.ok) {
      shortcutStore.saveShortcuts(result.config)
    } else {
      // Restore previously valid shortcuts if registration failed
      windowManager.registerGlobalShortcuts(shortcutStore.getShortcuts())
    }
    return result
  })

  ipcMain.handle('desktop:reset-shortcuts', () => {
    const defaults = shortcutStore.resetShortcuts()
    return windowManager.registerGlobalShortcuts(defaults)
  })

  ipcMain.handle('desktop:open-quick-assistant', async () => {
    await openShortcutQuickAssistant()
  })

}

async function init() {
  await app.whenReady()
  Menu.setApplicationMenu(null)

  connectionStore = new ConnectionStore()
  shortcutStore = new ShortcutStore()
  serviceManager = new LocalServiceManager()
  proxyManager = new ProxyManager(connectionStore, serviceManager)
  windowManager = new WindowManager({
    onQuitRequested: () => {
      app.quit()
    },
    onOpenShortcutQuickAssistant: openShortcutQuickAssistant,
    onBeforeShowMainWindow: async () => {
      const activeId = connectionStore.getActiveConnection().id
      const port = await ensureConnectionReady(activeId)
      await windowManager.activateConnectionView(activeId, port)
      broadcastStatus()
    },
    onSwitchConnection: async (id: string) => {
      try {
        await openAndActivateConnection(id)
        await windowManager.showMainWindow()
      } catch (e: any) {
        console.error('[Main] Failed to switch connection from tray:', e?.message || e)
      }
    },
  })

  serviceManager.onStatusChange((_status) => {
    broadcastStatus()
  })

  registerIpcHandlers()
  windowManager.initTray()
  refreshTrayMenu()
  windowManager.registerGlobalShortcuts(shortcutStore.getShortcuts())

  await windowManager.createMainWindow()

  // Lazy load: only start/load the active connection on startup;
  // other openIds stay unloaded in the top shell until clicked.
  const active = connectionStore.getActiveConnection()
  const activePort = await ensureConnectionReady(active.id)
  await windowManager.activateConnectionView(active.id, activePort)
  broadcastStatus()

  app.on('activate', async () => {
    await windowManager.showMainWindow()
  })
}

app.on('window-all-closed', () => {
  // Keep application alive in system tray until explicitly quit
})

let isShuttingDown = false
app.on('before-quit', async (e) => {
  if (isShuttingDown) return
  isShuttingDown = true
  e.preventDefault()

  try {
    if (windowManager) {
      windowManager.cleanup()
    }
    if (serviceManager) {
      await serviceManager.stop()
    }
    if (proxyManager) {
      await proxyManager.stopAll()
    }
  } catch (err) {
    console.error('[Main] Shutdown error:', err)
  } finally {
    app.exit(0)
  }
})

init().catch((err) => {
  console.error('[Main] Application failed to initialize:', err)
  app.exit(1)
})
