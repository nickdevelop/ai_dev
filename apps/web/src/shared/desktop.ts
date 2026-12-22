import { ref, computed } from 'vue'

export type ConnectionType = 'local' | 'remote'

export interface ServerConnection {
  id: string
  name: string
  type: ConnectionType
  url?: string
  token?: string
  allowInsecureTls?: boolean
  createdAt: number
  lastConnectedAt?: number
}

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'

export interface LocalServiceStatus {
  running: boolean
  pid?: number
  port?: number
  error?: string
}

export interface ConnectionActivity {
  runningSessions: number
  pendingInteractions: number
}

export interface ConnectionRuntimeInfo {
  id: string
  state: ConnectionState
  loaded: boolean
  proxyPort?: number
  runningSessions: number
  pendingInteractions: number
  statusMessage?: string
}

export interface DesktopStatus {
  activeConnectionId: string
  selfConnectionId: string
  openConnectionIds: string[]
  shortcutConnectionId: string
  connectionState: ConnectionState
  statusMessage?: string
  localService: LocalServiceStatus
  proxyPort: number
  runtimes: Record<string, ConnectionRuntimeInfo>
}

export interface TestConnectionResult {
  ok: boolean
  status?: number
  message?: string
  latencyMs?: number
  version?: string
}

export interface ShortcutConfig {
  quickAssistant: string
  terminal: string
}

export interface SaveShortcutsResult {
  ok: boolean
  config: ShortcutConfig
  errors?: Partial<Record<keyof ShortcutConfig, string>>
}

export interface OpenTerminalTabPayload {
  type: 'local' | 'server'
  cwd?: string
  projectName?: string
  serverId?: number
  serverName?: string
}

export interface DesktopIpcApi {
  getConnections: () => Promise<ServerConnection[]>
  saveConnection: (connection: Omit<ServerConnection, 'createdAt' | 'id'> & { id?: string }) => Promise<ServerConnection>
  removeConnection: (id: string) => Promise<boolean>
  switchConnection: (id: string) => Promise<DesktopStatus>
  openConnection?: (id: string) => Promise<DesktopStatus>
  closeConnection?: (id: string) => Promise<DesktopStatus>
  setShortcutConnection?: (id: string) => Promise<DesktopStatus>
  reportActivity?: (activity: ConnectionActivity) => void
  getStatus: () => Promise<DesktopStatus>
  testConnection: (url: string, token?: string, allowInsecureTls?: boolean) => Promise<TestConnectionResult>
  openDirectoryDialog: (defaultPath?: string) => Promise<string | null>
  onStatusChanged: (callback: (status: DesktopStatus) => void) => () => void
  onNavigate?: (callback: (routePath: string) => void) => () => void
  getShortcuts?: () => Promise<ShortcutConfig>
  saveShortcuts?: (config: ShortcutConfig) => Promise<SaveShortcutsResult>
  resetShortcuts?: () => Promise<SaveShortcutsResult>
  openQuickAssistant?: () => Promise<void>
  openTerminalTab?: (payload: OpenTerminalTabPayload) => Promise<void>
  onTerminalTabAppend?: (callback: (payload: OpenTerminalTabPayload) => void) => () => void
  onTerminalCheckClose?: (callback: () => void) => () => void
  respondTerminalClose?: (allowClose: boolean) => void
}

export function isStandaloneWindow(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/standalone/')
}

declare global {
  interface Window {
    desktopAPI?: DesktopIpcApi
  }
}

export const isDesktopApp = typeof window !== 'undefined' && Boolean(window.desktopAPI)

const desktopStatus = ref<DesktopStatus | null>(null)
const desktopConnections = ref<ServerConnection[]>([])
const isInitialized = ref(false)
let removeListener: (() => void) | null = null

export function useDesktopConnection() {
  const isDesktop = computed(() => typeof window !== 'undefined' && Boolean(window.desktopAPI))

  const activeConnection = computed(() => {
    if (!desktopStatus.value) return null
    return desktopConnections.value.find((c) => c.id === desktopStatus.value?.activeConnectionId) || null
  })

  const selfConnection = computed(() => {
    if (!desktopStatus.value) return null
    const targetId = desktopStatus.value.selfConnectionId || desktopStatus.value.activeConnectionId
    return desktopConnections.value.find((c) => c.id === targetId) || null
  })

  const isLocal = computed(() => selfConnection.value?.type === 'local')

  const openConnectionIds = computed(() => desktopStatus.value?.openConnectionIds ?? [])

  const shortcutConnectionId = computed(() => desktopStatus.value?.shortcutConnectionId ?? 'local')

  const runtimes = computed(() => desktopStatus.value?.runtimes ?? {})

  async function refresh() {
    if (!window.desktopAPI) return
    try {
      const [status, conns] = await Promise.all([
        window.desktopAPI.getStatus(),
        window.desktopAPI.getConnections(),
      ])
      desktopStatus.value = status
      desktopConnections.value = conns
    } catch (e) {
      console.error('[useDesktopConnection] refresh failed:', e)
    }
  }

  async function openTarget(id: string) {
    if (!window.desktopAPI) return
    const newStatus = window.desktopAPI.openConnection
      ? await window.desktopAPI.openConnection(id)
      : await window.desktopAPI.switchConnection(id)
    desktopStatus.value = newStatus
    const conns = await window.desktopAPI.getConnections()
    desktopConnections.value = conns
  }

  async function switchTarget(id: string) {
    return openTarget(id)
  }

  async function closeTarget(id: string) {
    if (!window.desktopAPI?.closeConnection) return
    desktopStatus.value = await window.desktopAPI.closeConnection(id)
  }

  async function setShortcutTarget(id: string) {
    if (!window.desktopAPI?.setShortcutConnection) return
    desktopStatus.value = await window.desktopAPI.setShortcutConnection(id)
  }

  function reportActivity(activity: ConnectionActivity) {
    window.desktopAPI?.reportActivity?.(activity)
  }

  async function save(conn: Omit<ServerConnection, 'createdAt' | 'id'> & { id?: string }) {
    if (!window.desktopAPI) throw new Error('Not running in desktop app')
    const saved = await window.desktopAPI.saveConnection(conn)
    await refresh()
    return saved
  }

  async function remove(id: string) {
    if (!window.desktopAPI) return false
    const ok = await window.desktopAPI.removeConnection(id)
    await refresh()
    return ok
  }

  async function test(url: string, token?: string, allowInsecureTls?: boolean) {
    if (!window.desktopAPI) return { ok: false, message: 'Not desktop environment' }
    return window.desktopAPI.testConnection(url, token, allowInsecureTls)
  }

  async function chooseDirectory(defaultPath?: string) {
    if (!window.desktopAPI) return null
    return window.desktopAPI.openDirectoryDialog(defaultPath)
  }

  if (typeof window !== 'undefined' && window.desktopAPI && !isInitialized.value) {
    isInitialized.value = true
    refresh()
    removeListener = window.desktopAPI.onStatusChanged((status) => {
      desktopStatus.value = status
    })
  }

  return {
    isDesktop,
    status: desktopStatus,
    connections: desktopConnections,
    activeConnection,
    selfConnection,
    isLocal,
    openConnectionIds,
    shortcutConnectionId,
    runtimes,
    refresh,
    openTarget,
    switchTarget,
    closeTarget,
    setShortcutTarget,
    reportActivity,
    save,
    remove,
    test,
    chooseDirectory,
  }
}

export function resetDesktopStateForTesting() {
  desktopStatus.value = null
  desktopConnections.value = []
  isInitialized.value = false
  if (removeListener) {
    removeListener()
    removeListener = null
  }
}
