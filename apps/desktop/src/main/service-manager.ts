import { spawn, type ChildProcess } from 'node:child_process'
import * as http from 'node:http'
import * as net from 'node:net'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { app } from 'electron'
import type { LocalServiceStatus } from '../shared/types'

function allocateFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, host, () => {
      const addr = srv.address()
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate free local port')))
        return
      }
      const { port } = addr
      srv.close(() => resolve(port))
    })
  })
}

export class LocalServiceManager {
  private process: ChildProcess | null = null
  private port: number | null = null
  private status: LocalServiceStatus = { running: false }
  private statusListeners: Array<(status: LocalServiceStatus) => void> = []

  constructor() {}

  public onStatusChange(listener: (status: LocalServiceStatus) => void): () => void {
    this.statusListeners.push(listener)
    return () => {
      this.statusListeners = this.statusListeners.filter((l) => l !== listener)
    }
  }

  private notify() {
    for (const listener of this.statusListeners) {
      listener(this.getStatus())
    }
  }

  public getStatus(): LocalServiceStatus {
    return {
      ...this.status,
      port: this.port ?? undefined,
      pid: this.process?.pid ?? undefined,
    }
  }

  public getPort(): number | null {
    return this.port
  }

  /**
   * Resolves the Node-targeted slim server bundle (server.mjs) which runs under
   * Electron's embedded Node.js runtime (ELECTRON_RUN_AS_NODE=1) with node:sqlite.
   */
  public resolveServerBundlePath(): string {
    if (process.env.PLATFORM_SERVER_BUNDLE && fs.existsSync(process.env.PLATFORM_SERVER_BUNDLE)) {
      return process.env.PLATFORM_SERVER_BUNDLE
    }

    const resourcesPath =
      typeof process !== 'undefined' && process.resourcesPath ? process.resourcesPath : ''

    const candidates = [
      ...(resourcesPath
        ? [
            path.join(resourcesPath, 'server', 'server.mjs'),
            path.join(resourcesPath, 'server.mjs'),
          ]
        : []),
      // Compiled layout: apps/desktop/dist/main/service-manager.js -> apps/desktop/dist/server.mjs
      path.resolve(__dirname, '../server.mjs'),
      path.resolve(process.cwd(), 'dist', 'server.mjs'),
      path.resolve(process.cwd(), 'apps', 'desktop', 'dist', 'server.mjs'),
    ]

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate
      }
    }

    return path.resolve(__dirname, '../server.mjs')
  }

  public resolveWebDistDir(): string {
    const resourcesPath =
      typeof process !== 'undefined' && process.resourcesPath ? process.resourcesPath : ''

    const candidates = [
      ...(resourcesPath
        ? [
            path.join(resourcesPath, 'web', 'dist'),
            path.join(resourcesPath, 'web'),
          ]
        : []),
      // Compiled layout: apps/desktop/dist/main/ -> apps/web/dist
      path.resolve(__dirname, '../../../web/dist'),
      path.resolve(process.cwd(), '../web/dist'),
      path.resolve(process.cwd(), 'apps/web/dist'),
    ]

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(path.join(candidate, 'index.html'))) {
        return candidate
      }
    }

    return path.resolve(__dirname, '../../../web/dist')
  }

  public resolveDataDir(): string {
    const dataDir =
      process.env.PLATFORM_DESKTOP_DATA_DIR || path.join(app.getPath('userData'), 'data')
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true })
    }
    return dataDir
  }

  public async start(): Promise<number> {
    if (this.process && !this.process.killed && this.port) {
      return this.port
    }

    const bundlePath = this.resolveServerBundlePath()
    if (!fs.existsSync(bundlePath)) {
      const err = `Server bundle not found at: ${bundlePath}. Please run 'bun run build:server' first.`
      this.status = { running: false, error: err }
      this.notify()
      throw new Error(err)
    }

    const dataDir = this.resolveDataDir()
    const webDistDir = this.resolveWebDistDir()
    const port = await allocateFreePort('127.0.0.1')

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      WEB_DIST_DIR: webDistDir,
    }

    const child = spawn(process.execPath, [bundlePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    })

    this.process = child
    this.port = port
    this.status = { running: false }
    this.notify()

    // Always drain stdout/stderr so OS pipe buffers never stall the child server.
    child.stdout?.resume()
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(`[local-service] ${chunk.toString()}`)
    })

    let earlyExitError: Error | null = null
    const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
      const msg = `Local server exited prematurely (code=${code}, signal=${signal})`
      earlyExitError = new Error(msg)
      if (this.process === child) {
        this.process = null
        this.port = null
        this.status = { running: false, error: code !== 0 ? msg : undefined }
        this.notify()
      }
    }

    child.once('error', (err) => {
      earlyExitError = err
      if (this.process === child) {
        this.process = null
        this.port = null
        this.status = { running: false, error: err.message }
        this.notify()
      }
    })

    child.once('exit', onEarlyExit)

    try {
      await this.waitForHealth(port, 15_000, () => earlyExitError)
      this.status = { running: true }
      this.notify()
      return port
    } catch (err: any) {
      await this.stop().catch(() => {})
      const msg = err?.message || String(err)
      this.status = { running: false, error: msg }
      this.notify()
      throw err
    }
  }

  private async waitForHealth(
    port: number,
    timeoutMs: number,
    getEarlyError: () => Error | null,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const earlyErr = getEarlyError()
      if (earlyErr) throw earlyErr

      const ok = await new Promise<boolean>((resolve) => {
        const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
          res.resume()
          resolve(res.statusCode === 200)
        })
        req.on('error', () => resolve(false))
        req.setTimeout(500, () => {
          req.destroy()
          resolve(false)
        })
      })
      if (ok) return
      await new Promise((r) => setTimeout(r, 150))
    }
    throw new Error(`Timed out waiting for local backend health on 127.0.0.1:${port}`)
  }

  public async stop(): Promise<void> {
    const child = this.process
    if (!child) {
      this.port = null
      this.status = { running: false }
      this.notify()
      return
    }

    return new Promise<void>((resolve) => {
      let exited = false
      const finish = () => {
        if (exited) return
        exited = true
        clearTimeout(forceKillTimer)
        if (this.process === child) {
          this.process = null
          this.port = null
        }
        this.status = { running: false }
        this.notify()
        resolve()
      }

      const forceKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {}
        finish()
      }, 5000)

      child.once('exit', finish)

      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          child.kill('SIGTERM')
        }
      } catch {
        try {
          child.kill()
        } catch {}
      }
    })
  }
}
