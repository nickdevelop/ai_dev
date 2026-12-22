import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectionActivity, DesktopIpcApi, DesktopStatus } from '../shared/types'

const api: DesktopIpcApi = {
  getConnections: () => ipcRenderer.invoke('desktop:get-connections'),
  saveConnection: (connection) => ipcRenderer.invoke('desktop:save-connection', connection),
  removeConnection: (id) => ipcRenderer.invoke('desktop:remove-connection', id),
  switchConnection: (id) => ipcRenderer.invoke('desktop:switch-connection', id),
  openConnection: (id) => ipcRenderer.invoke('desktop:open-connection', id),
  closeConnection: (id) => ipcRenderer.invoke('desktop:close-connection', id),
  setShortcutConnection: (id) => ipcRenderer.invoke('desktop:set-shortcut-connection', id),
  reportActivity: (activity: ConnectionActivity) => ipcRenderer.send('desktop:report-activity', activity),
  getStatus: () => ipcRenderer.invoke('desktop:get-status'),
  testConnection: (url, token, allowInsecureTls) =>
    ipcRenderer.invoke('desktop:test-connection', url, token, allowInsecureTls),
  openDirectoryDialog: (defaultPath) => ipcRenderer.invoke('desktop:open-directory-dialog', defaultPath),
  onStatusChanged: (callback) => {
    const subscription = (_event: Electron.IpcRendererEvent, status: DesktopStatus) => callback(status)
    ipcRenderer.on('desktop:status-changed', subscription)
    return () => {
      ipcRenderer.removeListener('desktop:status-changed', subscription)
    }
  },
  onNavigate: (callback) => {
    const subscription = (_event: Electron.IpcRendererEvent, routePath: string) => callback(routePath)
    ipcRenderer.on('desktop:navigate', subscription)
    return () => {
      ipcRenderer.removeListener('desktop:navigate', subscription)
    }
  },
  getShortcuts: () => ipcRenderer.invoke('desktop:get-shortcuts'),
  saveShortcuts: (config) => ipcRenderer.invoke('desktop:save-shortcuts', config),
  resetShortcuts: () => ipcRenderer.invoke('desktop:reset-shortcuts'),
  openQuickAssistant: () => ipcRenderer.invoke('desktop:open-quick-assistant'),
}

contextBridge.exposeInMainWorld('desktopAPI', api)
