import * as fs from 'node:fs'
import * as path from 'node:path'
import { app, safeStorage } from 'electron'
import { ServerConnection } from '../shared/types'

interface StoreData {
  activeId: string
  openIds: string[]
  shortcutConnectionId: string
  connections: ServerConnection[]
}

const DEFAULT_LOCAL_CONNECTION: ServerConnection = {
  id: 'local',
  name: '本地',
  type: 'local',
  createdAt: Date.now(),
}

export class ConnectionStore {
  private filePath: string
  private data: StoreData

  constructor(customUserDataPath?: string) {
    const userData = customUserDataPath || (app?.getPath ? app.getPath('userData') : path.join(process.cwd(), '.desktop-data'))
    this.filePath = path.join(userData, 'connections.json')
    this.data = this.load()
  }

  private load(): StoreData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8')
        const parsed = JSON.parse(raw) as Partial<StoreData>
        let connections = Array.isArray(parsed.connections) ? [...parsed.connections] : []
        // Ensure default local connection exists and migrate legacy default name
        if (!connections.some((c) => c.id === 'local')) {
          connections = [DEFAULT_LOCAL_CONNECTION, ...connections]
        } else {
          connections = connections.map((c) =>
            c.id === 'local' && c.name === '本地内置服务' ? { ...c, name: '本地' } : c,
          )
        }
        const validIds = new Set(connections.map((c) => c.id))
        const activeId = parsed.activeId && validIds.has(parsed.activeId)
          ? parsed.activeId
          : 'local'

        const seenOpen = new Set<string>()
        const openIds: string[] = []
        if (Array.isArray(parsed.openIds)) {
          for (const id of parsed.openIds) {
            if (typeof id === 'string' && validIds.has(id) && !seenOpen.has(id)) {
              seenOpen.add(id)
              openIds.push(id)
            }
          }
        }
        if (openIds.length === 0) {
          openIds.push(activeId)
        } else if (!seenOpen.has(activeId)) {
          openIds.push(activeId)
        }

        const shortcutConnectionId =
          parsed.shortcutConnectionId && validIds.has(parsed.shortcutConnectionId)
            ? parsed.shortcutConnectionId
            : 'local'

        return { activeId, openIds, shortcutConnectionId, connections }
      }
    } catch (e) {
      console.error('[ConnectionStore] Failed to load connections, using defaults:', e)
    }

    return {
      activeId: 'local',
      openIds: ['local'],
      shortcutConnectionId: 'local',
      connections: [DEFAULT_LOCAL_CONNECTION],
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.filePath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8')
    } catch (e) {
      console.error('[ConnectionStore] Failed to save connections:', e)
    }
  }

  private encryptToken(token: string): string {
    if (!token) return ''
    try {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        return 'enc:' + safeStorage.encryptString(token).toString('base64')
      }
    } catch (e) {
      console.warn('[ConnectionStore] safeStorage failed, fallback to base64:', e)
    }
    return 'b64:' + Buffer.from(token).toString('base64')
  }

  private decryptToken(encrypted: string): string {
    if (!encrypted) return ''
    try {
      if (encrypted.startsWith('enc:') && safeStorage && safeStorage.isEncryptionAvailable()) {
        const buf = Buffer.from(encrypted.slice(4), 'base64')
        return safeStorage.decryptString(buf)
      }
      if (encrypted.startsWith('b64:')) {
        return Buffer.from(encrypted.slice(4), 'base64').toString('utf-8')
      }
    } catch (e) {
      console.warn('[ConnectionStore] Token decrypt failed:', e)
    }
    return encrypted
  }

  public getConnections(): ServerConnection[] {
    // Return sanitized connections without exposing actual password
    return this.data.connections.map((c) => ({
      ...c,
      token: c.token ? '***' : undefined,
    }))
  }

  public getRawConnection(id: string): (ServerConnection & { resolvedToken?: string }) | null {
    const conn = this.data.connections.find((c) => c.id === id)
    if (!conn) return null
    return {
      ...conn,
      resolvedToken: conn.token ? this.decryptToken(conn.token) : undefined,
    }
  }

  public getActiveConnection(): ServerConnection & { resolvedToken?: string } {
    const raw = this.getRawConnection(this.data.activeId)
    if (raw) return raw
    return {
      ...DEFAULT_LOCAL_CONNECTION,
      resolvedToken: undefined,
    }
  }

  public getOpenIds(): string[] {
    return [...this.data.openIds]
  }

  public openConnection(id: string): boolean {
    const conn = this.data.connections.find((c) => c.id === id)
    if (!conn) return false

    if (!this.data.openIds.includes(id)) {
      this.data.openIds.push(id)
    }
    this.data.activeId = id
    conn.lastConnectedAt = Date.now()
    this.save()
    return true
  }

  public closeConnection(id: string): { closed: boolean; nextActiveId: string } {
    const idx = this.data.openIds.indexOf(id)
    if (idx === -1) {
      return { closed: false, nextActiveId: this.data.activeId }
    }
    // Keep the sole local tab open as the fallback workspace
    if (this.data.openIds.length <= 1 && id === 'local') {
      return { closed: false, nextActiveId: 'local' }
    }

    this.data.openIds.splice(idx, 1)
    if (this.data.openIds.length === 0) {
      this.data.openIds.push('local')
    }

    if (this.data.activeId === id) {
      this.data.activeId = this.data.openIds[idx] || this.data.openIds[idx - 1] || this.data.openIds[0] || 'local'
    }

    this.save()
    return { closed: true, nextActiveId: this.data.activeId }
  }

  public getShortcutConnectionId(): string {
    if (this.data.connections.some((c) => c.id === this.data.shortcutConnectionId)) {
      return this.data.shortcutConnectionId
    }
    return 'local'
  }

  public setShortcutConnectionId(id: string): boolean {
    if (!this.data.connections.some((c) => c.id === id)) {
      return false
    }
    this.data.shortcutConnectionId = id
    this.save()
    return true
  }

  public setActiveId(id: string): boolean {
    return this.openConnection(id)
  }

  public saveConnection(input: Omit<ServerConnection, 'createdAt' | 'id'> & { id?: string }): ServerConnection {
    const isNew = !input.id || input.id.trim() === ''
    const id = isNew ? 'conn_' + Math.random().toString(36).substring(2, 10) : input.id!

    const existingIndex = this.data.connections.findIndex((c) => c.id === id)
    let tokenToStore = input.token

    if (existingIndex >= 0) {
      // If updating and token is '***' or unchanged, keep existing token
      if (input.token === '***' || input.token === undefined) {
        tokenToStore = this.data.connections[existingIndex].token
      } else if (input.token) {
        tokenToStore = this.encryptToken(input.token)
      }
    } else if (input.token) {
      tokenToStore = this.encryptToken(input.token)
    }

    const newConn: ServerConnection = {
      id,
      name: input.name.trim() || (input.type === 'local' ? '本地' : '远程服务器'),
      type: input.type,
      url: input.type === 'remote' ? (input.url?.trim() || '') : undefined,
      token: tokenToStore,
      allowInsecureTls: input.type === 'remote' ? Boolean(input.allowInsecureTls) : undefined,
      createdAt: existingIndex >= 0 ? this.data.connections[existingIndex].createdAt : Date.now(),
      lastConnectedAt: existingIndex >= 0 ? this.data.connections[existingIndex].lastConnectedAt : undefined,
    }

    if (existingIndex >= 0) {
      this.data.connections[existingIndex] = newConn
    } else {
      this.data.connections.push(newConn)
    }

    this.save()
    return {
      ...newConn,
      token: newConn.token ? '***' : undefined,
    }
  }

  public removeConnection(id: string): boolean {
    if (id === 'local') return false // Local cannot be removed
    const lenBefore = this.data.connections.length
    this.data.connections = this.data.connections.filter((c) => c.id !== id)
    if (this.data.connections.length < lenBefore) {
      const openIdx = this.data.openIds.indexOf(id)
      if (openIdx !== -1) {
        this.data.openIds.splice(openIdx, 1)
      }
      if (this.data.openIds.length === 0) {
        this.data.openIds.push('local')
      }
      if (this.data.activeId === id) {
        this.data.activeId = this.data.openIds[openIdx] || this.data.openIds[openIdx - 1] || this.data.openIds[0] || 'local'
      }
      if (this.data.shortcutConnectionId === id) {
        this.data.shortcutConnectionId = 'local'
      }
      this.save()
      return true
    }
    return false
  }
}
