import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("desktopApi", {
  getServerUrl: (): Promise<string> => ipcRenderer.invoke("desktop:get-server-url"),
  switchConnection: (targetUrl: string | null): Promise<{ mode: "local" | "remote"; url: string }> =>
    ipcRenderer.invoke("desktop:switch-connection", targetUrl),
  getAppInfo: (): Promise<{ version: string; platform: string; mode: "local" | "remote"; url: string }> =>
    ipcRenderer.invoke("desktop:get-app-info"),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("desktop:open-external", url),
});
