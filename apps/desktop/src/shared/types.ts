export type ConnectionType = 'local' | 'remote'

export interface ServerConnection {
  id: string
  name: string
  type: ConnectionType
  url?: string // Required when type === 'remote', e.g. http://192.168.1.100:8080
  token?: string // Optional auth password/token
  allowInsecureTls?: boolean // Explicitly opt in to self-signed HTTPS certificates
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
  terminal?: string
}

export interface SaveShortcutsResult {
  ok: boolean
  config: ShortcutConfig
  errors?: Partial<Record<keyof ShortcutConfig, string>>
}

export interface DesktopIpcApi {
  getConnections: () => Promise<ServerConnection[]>
  saveConnection: (connection: Omit<ServerConnection, 'createdAt' | 'id'> & { id?: string }) => Promise<ServerConnection>
  removeConnection: (id: string) => Promise<boolean>
  switchConnection: (id: string) => Promise<DesktopStatus>
  openConnection: (id: string) => Promise<DesktopStatus>
  closeConnection: (id: string) => Promise<DesktopStatus>
  setShortcutConnection: (id: string) => Promise<DesktopStatus>
  reportActivity: (activity: ConnectionActivity) => void
  getStatus: () => Promise<DesktopStatus>
  testConnection: (url: string, token?: string, allowInsecureTls?: boolean) => Promise<TestConnectionResult>
  openDirectoryDialog: (defaultPath?: string) => Promise<string | null>
  onStatusChanged: (callback: (status: DesktopStatus) => void) => () => void
  onNavigate: (callback: (routePath: string) => void) => () => void
  getShortcuts: () => Promise<ShortcutConfig>
  saveShortcuts: (config: ShortcutConfig) => Promise<SaveShortcutsResult>
  resetShortcuts: () => Promise<SaveShortcutsResult>
  openQuickAssistant: () => Promise<void>
}
