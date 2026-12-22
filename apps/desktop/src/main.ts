import { app, BrowserWindow, globalShortcut, ipcMain, Menu, shell, Tray } from "electron";
import { join } from "node:path";
import { LocalServiceManager, resolveSidecarBinaryName } from "./local-service";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let currentMode: "local" | "remote" = "local";
let currentUrl = "";

const isPackaged = app.isPackaged;
const resourcesDir = isPackaged ? process.resourcesPath : join(__dirname, "../../../dist/bin");
const serverBundlePath = isPackaged
  ? join(process.resourcesPath, "server/server.mjs")
  : join(__dirname, "server.mjs");
const webDistDir = isPackaged
  ? join(process.resourcesPath, "web/dist")
  : join(__dirname, "../../web/dist");

const localService = new LocalServiceManager({
  resourcesDir,
  dataDir: join(app.getPath("userData"), "data"),
  webDistDir,
  serverBundlePath,
  devBinaryPath: join(__dirname, "../../../dist/bin", resolveSidecarBinaryName()),
});

function createMainWindow(targetUrl: string, partition: string) {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: "dev_platform",
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition,
    },
  });

  void win.loadURL(targetUrl);
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

async function openConnection(remoteUrl: string | null): Promise<{ mode: "local" | "remote"; url: string }> {
  if (remoteUrl && remoteUrl.trim()) {
    currentMode = "remote";
    currentUrl = remoteUrl.trim().replace(/\/+$/, "");
  } else {
    currentMode = "local";
    currentUrl = await localService.start();
  }

  const partition = currentMode === "local" ? "persist:local" : `persist:remote-${Buffer.from(currentUrl).toString("hex").slice(0, 16)}`;
  if (mainWindow && !mainWindow.isDestroyed()) {
    const prev = mainWindow;
    mainWindow = createMainWindow(currentUrl, partition);
    prev.close();
  } else {
    mainWindow = createMainWindow(currentUrl, partition);
  }

  return { mode: currentMode, url: currentUrl };
}

function registerIpc() {
  ipcMain.handle("desktop:get-server-url", () => currentUrl);
  ipcMain.handle("desktop:switch-connection", (_evt, targetUrl: string | null) => openConnection(targetUrl));
  ipcMain.handle("desktop:get-app-info", () => ({
    version: app.getVersion(),
    platform: `${process.platform}/${process.arch}`,
    mode: currentMode,
    url: currentUrl,
  }));
  ipcMain.handle("desktop:open-external", (_evt, url: string) => shell.openExternal(url));
}

function setupTray() {
  try {
    tray = new Tray(join(__dirname, "../icon.png"));
    tray.setToolTip("dev_platform");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "显示窗口", click: () => mainWindow?.show() },
        { label: "切换回本地服务", click: () => void openConnection(null) },
        { type: "separator" },
        { label: "退出", click: () => app.quit() },
      ])
    );
  } catch {
    // Optional tray icon in dev mode
  }
}

app.whenReady().then(async () => {
  registerIpc();
  await openConnection(process.env.DEV_PLATFORM_REMOTE_URL ?? null);
  setupTray();

  globalShortcut.register("CommandOrControl+Shift+D", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) mainWindow.hide();
    else mainWindow.show();
  });

  app.on("activate", () => {
    if (!mainWindow) void openConnection(currentMode === "remote" ? currentUrl : null);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  globalShortcut.unregisterAll();
  void localService.stop();
});
