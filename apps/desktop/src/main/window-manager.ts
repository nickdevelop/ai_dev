import {
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  Tray,
  WebContents,
  WebContentsView,
} from 'electron'
import * as path from 'node:path'
import { getAppIconPath } from './icon'
import { registerWebContentsShortcuts } from './shortcuts'
import type { SaveShortcutsResult, ServerConnection, ShortcutConfig } from '../shared/types'

export function getPartitionForConnection(connId: string): string {
  return `persist:conn_${connId}`
}

export interface WindowManagerCallbacks {
  onQuitRequested: () => void
  onOpenShortcutQuickAssistant: () => Promise<void> | void
  onBeforeShowMainWindow?: () => Promise<void> | void
  onSwitchConnection?: (id: string) => Promise<void> | void
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null
  private connectionViews = new Map<string, WebContentsView>()
  private activeViewConnId: string | null = null
  private quickAssistantWindow: BrowserWindow | null = null
  private quickAssistantConnId: string | null = null
  private webContentsToConnId = new Map<number, string>()
  private tray: Tray | null = null
  private trayMenuSignature = ''
  private isQuitting = false

  constructor(private callbacks: WindowManagerCallbacks) {}

  public getMainWindow(): BrowserWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null
  }

  public setQuitting(quitting: boolean): void {
    this.isQuitting = quitting
  }

  public getConnectionIdBySender(senderId: number): string | null {
    return this.webContentsToConnId.get(senderId) ?? null
  }

  public isConnectionViewLoaded(connId: string): boolean {
    const view = this.connectionViews.get(connId)
    return Boolean(view && !view.webContents.isDestroyed())
  }

  public getLoadedConnectionIds(): string[] {
    const ids: string[] = []
    for (const [id, view] of this.connectionViews.entries()) {
      if (!view.webContents.isDestroyed()) {
        ids.push(id)
      }
    }
    return ids
  }

  public hasQuickAssistantWindow(): boolean {
    return Boolean(this.quickAssistantWindow && !this.quickAssistantWindow.isDestroyed())
  }

  public getQuickAssistantConnId(): string | null {
    return this.hasQuickAssistantWindow() ? this.quickAssistantConnId : null
  }

  public getAllWebContentsWithConnId(): Array<{ webContents: WebContents; connId: string }> {
    const result: Array<{ webContents: WebContents; connId: string }> = []

    for (const [connId, view] of this.connectionViews.entries()) {
      if (!view.webContents.isDestroyed()) {
        result.push({ webContents: view.webContents, connId })
      }
    }

    if (this.quickAssistantWindow && !this.quickAssistantWindow.isDestroyed() && this.quickAssistantConnId) {
      result.push({ webContents: this.quickAssistantWindow.webContents, connId: this.quickAssistantConnId })
    }

    return result
  }

  public initTray(): void {
    if (this.tray) return
    const iconPath = getAppIconPath()
    const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
    this.tray = new Tray(icon)
    this.tray.setToolTip('AI-Dev-Platform')

    this.updateTrayMenu([], 'local')
    this.tray.on('click', () => {
      void this.showMainWindow()
    })
  }

  public updateTrayMenu(connections: ServerConnection[], activeId: string): void {
    if (!this.tray) return
    const signature = `${activeId}|${connections.map((c) => `${c.id}:${c.type}:${c.name}`).join(',')}`
    if (signature === this.trayMenuSignature) return
    this.trayMenuSignature = signature

    const switchItems: Electron.MenuItemConstructorOptions[] = connections.map((conn) => ({
      label: conn.type === 'local' ? `${conn.name}（本地）` : conn.name,
      type: 'radio',
      checked: conn.id === activeId,
      click: () => {
        if (this.callbacks.onSwitchConnection) {
          void this.callbacks.onSwitchConnection(conn.id)
        } else {
          void this.showMainWindow()
        }
      },
    }))

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: '显示主窗口',
        click: () => {
          void this.showMainWindow()
        },
      },
      {
        label: '快捷助手',
        click: () => {
          void this.callbacks.onOpenShortcutQuickAssistant()
        },
      },
      ...(switchItems.length > 0
        ? [
            { type: 'separator' as const },
            {
              label: '切换连接',
              submenu: switchItems,
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '退出应用',
        click: () => {
          this.isQuitting = true
          this.callbacks.onQuitRequested()
        },
      },
    ]

    this.tray.setContextMenu(Menu.buildFromTemplate(template))
  }

  public async createMainWindow(): Promise<BrowserWindow> {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      return this.mainWindow
    }

    const iconPath = getAppIconPath()
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 1024,
      minHeight: 650,
      title: 'AI-Dev-Platform',
      ...(iconPath ? { icon: iconPath } : {}),
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    })

    win.removeMenu()
    registerWebContentsShortcuts(win.webContents)

    const relayout = () => this.layoutActiveView()
    win.on('resize', relayout)
    win.on('maximize', relayout)
    win.on('unmaximize', relayout)
    win.on('enter-full-screen', relayout)
    win.on('leave-full-screen', relayout)

    win.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault()
        win.hide()
      }
    })

    win.on('closed', () => {
      for (const view of this.connectionViews.values()) {
        if (!view.webContents.isDestroyed()) {
          this.webContentsToConnId.delete(view.webContents.id)
          view.webContents.close()
        }
      }
      this.connectionViews.clear()
      this.activeViewConnId = null
      this.mainWindow = null
    })

    this.mainWindow = win
    return win
  }

  public layoutActiveView(): void {
    const win = this.getMainWindow()
    if (!win || !this.activeViewConnId) return
    const view = this.connectionViews.get(this.activeViewConnId)
    if (!view || view.webContents.isDestroyed()) return

    const [contentWidth, contentHeight] = win.getContentSize()
    view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(0, contentWidth),
      height: Math.max(0, contentHeight),
    })
  }

  public async activateConnectionView(connId: string, proxyPort: number): Promise<WebContentsView> {
    const win = await this.createMainWindow()

    for (const [id, existingView] of this.connectionViews.entries()) {
      if (id !== connId && !existingView.webContents.isDestroyed()) {
        existingView.setVisible(false)
      }
    }

    const existing = this.connectionViews.get(connId)
    if (existing && !existing.webContents.isDestroyed()) {
      this.activeViewConnId = connId
      existing.setVisible(true)
      this.layoutActiveView()
      if (win.isFocused()) {
        existing.webContents.focus()
      }
      return existing
    }

    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        partition: getPartitionForConnection(connId),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        backgroundThrottling: false,
      },
    })

    registerWebContentsShortcuts(view.webContents)

    const wcId = view.webContents.id
    this.webContentsToConnId.set(wcId, connId)
    view.webContents.once('destroyed', () => {
      this.webContentsToConnId.delete(wcId)
      if (this.connectionViews.get(connId) === view) {
        this.connectionViews.delete(connId)
      }
      if (this.activeViewConnId === connId) {
        this.activeViewConnId = null
      }
    })

    this.connectionViews.set(connId, view)
    this.activeViewConnId = connId

    win.contentView.addChildView(view)
    view.setVisible(true)
    this.layoutActiveView()

    await view.webContents.loadURL(`http://127.0.0.1:${proxyPort}`)
    if (this.activeViewConnId !== connId && !view.webContents.isDestroyed()) {
      view.setVisible(false)
    } else if (win.isFocused() && !view.webContents.isDestroyed()) {
      view.webContents.focus()
    }

    return view
  }

  public closeConnectionView(connId: string): void {
    const view = this.connectionViews.get(connId)
    if (!view) return

    this.connectionViews.delete(connId)
    if (this.activeViewConnId === connId) {
      this.activeViewConnId = null
    }

    const win = this.getMainWindow()
    if (win) {
      try {
        win.contentView.removeChildView(view)
      } catch {}
    }

    if (!view.webContents.isDestroyed()) {
      this.webContentsToConnId.delete(view.webContents.id)
      view.webContents.close()
    }
  }

  public reloadConnectionView(connId: string): void {
    const view = this.connectionViews.get(connId)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.reload()
    }
  }

  public async navigateActiveViewToConnections(): Promise<{ navigated: boolean; reason?: 'no_view' | 'login' }> {
    const win = this.getMainWindow()
    if (!win || !this.activeViewConnId) {
      return { navigated: false, reason: 'no_view' }
    }
    const view = this.connectionViews.get(this.activeViewConnId)
    if (!view || view.webContents.isDestroyed()) {
      return { navigated: false, reason: 'no_view' }
    }

    const currentUrl = view.webContents.getURL() || ''
    try {
      const parsed = new URL(currentUrl)
      if (parsed.pathname === '/login') {
        return { navigated: false, reason: 'login' }
      }
    } catch {
      // Ignore URL parse error and try IPC navigation
    }

    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    view.webContents.focus()
    view.webContents.send('desktop:navigate', '/settings/connections')
    return { navigated: true }
  }

  public async showMainWindow(): Promise<void> {
    const win = this.getMainWindow()
    if (!win) {
      await this.createMainWindow()
      await this.callbacks.onBeforeShowMainWindow?.()
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    this.layoutActiveView()
  }

  /**
   * Switch behavior for Quick Assistant:
   * - Not created: create & focus
   * - Hidden or unfocused (covered): show & focus
   * - Visible & focused: hide (keep state, do not destroy)
   * Closing via window 'X' destroys the window completely.
   */
  public async toggleQuickAssistantWindow(connId: string, connName: string, proxyPort: number): Promise<void> {
    if (this.hasQuickAssistantWindow() && this.quickAssistantConnId !== connId) {
      this.resetQuickAssistantWindow()
    }

    const win = this.quickAssistantWindow && !this.quickAssistantWindow.isDestroyed()
      ? this.quickAssistantWindow
      : null

    if (win) {
      if (win.isVisible() && win.isFocused()) {
        win.hide()
      } else {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      return
    }

    const iconPath = getAppIconPath()
    const newWin = new BrowserWindow({
      width: 480,
      height: 640,
      minWidth: 380,
      minHeight: 480,
      title: `快捷助手 · ${connName}`,
      ...(iconPath ? { icon: iconPath } : {}),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        partition: getPartitionForConnection(connId),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    })

    newWin.removeMenu()
    registerWebContentsShortcuts(newWin.webContents)

    const wcId = newWin.webContents.id
    this.webContentsToConnId.set(wcId, connId)

    newWin.on('closed', () => {
      this.webContentsToConnId.delete(wcId)
      if (this.quickAssistantWindow === newWin) {
        this.quickAssistantWindow = null
        this.quickAssistantConnId = null
      }
    })

    this.quickAssistantWindow = newWin
    this.quickAssistantConnId = connId
    await newWin.loadURL(`http://127.0.0.1:${proxyPort}/standalone/assistant`)
  }

  public resetQuickAssistantWindow(): void {
    const win = this.quickAssistantWindow && !this.quickAssistantWindow.isDestroyed()
      ? this.quickAssistantWindow
      : null
    this.quickAssistantWindow = null
    this.quickAssistantConnId = null
    if (win) {
      this.webContentsToConnId.delete(win.webContents.id)
      win.destroy()
    }
  }

  public registerGlobalShortcuts(config: ShortcutConfig): SaveShortcutsResult {
    globalShortcut.unregisterAll()
    const errors: Partial<Record<keyof ShortcutConfig, string>> = {}

    const qaKey = (config.quickAssistant || '').trim()

    if (qaKey) {
      try {
        const ok = globalShortcut.register(qaKey, () => {
          void this.callbacks.onOpenShortcutQuickAssistant()
        })
        if (!ok) {
          errors.quickAssistant = `快捷键 ${qaKey} 注册失败，可能已被其他程序占用`
        }
      } catch (e: any) {
        errors.quickAssistant = e?.message || `快捷键 ${qaKey} 格式无效`
      }
    }

    return {
      ok: Object.keys(errors).length === 0,
      config: { quickAssistant: qaKey, terminal: '' },
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    }
  }

  public cleanup(): void {
    this.isQuitting = true
    try {
      globalShortcut.unregisterAll()
    } catch {}

    if (this.tray) {
      this.tray.destroy()
      this.tray = null
      this.trayMenuSignature = ''
    }

    for (const view of this.connectionViews.values()) {
      if (!view.webContents.isDestroyed()) {
        this.webContentsToConnId.delete(view.webContents.id)
        view.webContents.close()
      }
    }
    this.connectionViews.clear()
    this.activeViewConnId = null

    if (this.quickAssistantWindow && !this.quickAssistantWindow.isDestroyed()) {
      this.quickAssistantWindow.destroy()
    }
    this.quickAssistantWindow = null
    this.quickAssistantConnId = null

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.destroy()
    }
    this.mainWindow = null
    this.webContentsToConnId.clear()
  }
}
