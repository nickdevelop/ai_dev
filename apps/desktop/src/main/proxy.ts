import * as http from 'node:http'
import * as https from 'node:https'
import * as net from 'node:net'
import * as tls from 'node:tls'
import * as stream from 'node:stream'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { ConnectionStore } from './connection-store'
import { LocalServiceManager } from './service-manager'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

export interface ProxyTarget {
  host: string
  port: number
  isHttps: boolean
  basePath: string
  allowInsecureTls: boolean
}

function resolveDefaultWebDir(): string {
  // 1. Packaged directory (ai_dev extraResources places web/dist under resourcesPath/web/dist)
  const resourcesPath = typeof process !== 'undefined' && process.resourcesPath ? process.resourcesPath : ''
  if (resourcesPath) {
    for (const packagedPath of [path.join(resourcesPath, 'web', 'dist'), path.join(resourcesPath, 'web')]) {
      if (fs.existsSync(path.join(packagedPath, 'index.html'))) {
        return packagedPath
      }
    }
  }

  // 2. Development directory
  for (const candidate of [
    path.resolve(__dirname, '../../../web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
    path.resolve(process.cwd(), 'web/dist'),
  ]) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate
    }
  }

  return path.resolve(__dirname, '../../../web/dist')
}

export class ConnectionProxy {
  private server: http.Server
  private port: number = 0
  private webDir: string
  // Long-lived data connections currently piped to this proxy's backend target:
  // SSE event streams and WebSocket upgrades.
  private activeConnections = new Set<{ client: stream.Duplex; target: stream.Duplex }>()

  constructor(
    private targetResolver: () => ProxyTarget | null,
    customWebDir?: string,
  ) {
    this.webDir = customWebDir || resolveDefaultWebDir()
    this.server = http.createServer((req, res) => this.handleHttpRequest(req, res))
    this.server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
    // SSE frames are small and flushed per frame; leave Nagle on and the
    // renderer-visible stream stalls in multi-second batches until delayed
    // ACKs release them. Disable coalescing on every accepted connection.
    this.server.on('connection', (socket: net.Socket) => {
      socket.setNoDelay(true)
    })
  }

  public async start(preferredPort: number = 0): Promise<number> {
    if (this.port > 0 && this.server.listening) {
      return this.port
    }
    return new Promise((resolve, reject) => {
      const tryListen = (port: number) => {
        const onError = (err: any) => {
          this.server.removeListener('error', onError)
          if (port !== 0) {
            // Port might be in use, fallback to random available port
            tryListen(0)
          } else {
            reject(err)
          }
        }
        this.server.once('error', onError)
        this.server.listen(port, '127.0.0.1', () => {
          this.server.removeListener('error', onError)
          const addr = this.server.address() as net.AddressInfo
          this.port = addr.port
          resolve(this.port)
        })
      }
      tryListen(preferredPort)
    })
  }

  public getPort(): number {
    return this.port
  }

  /**
   * Hard-cut every long-lived connection piped to the backend target.
   * Used when editing a connection's endpoint/TLS settings or shutting down.
   */
  public closeAllConnections(): void {
    for (const { client, target } of [...this.activeConnections]) {
      client.destroy()
      target.destroy()
    }
    this.activeConnections.clear()
  }

  public async stop(): Promise<void> {
    this.closeAllConnections()
    if (!this.server.listening) {
      this.port = 0
      return
    }
    return new Promise((resolve) => {
      this.server.close(() => {
        this.port = 0
        resolve()
      })
    })
  }

  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const reqUrl = req.url || '/'
    const parsedUrl = url.parse(reqUrl)
    const pathname = parsedUrl.pathname || '/'

    // Pass through API, Service Proxy, and MCP gateway requests to the backend
    if (
      pathname.startsWith('/api') ||
      pathname.startsWith('/proxy') ||
      pathname === '/mcp' ||
      pathname.startsWith('/mcp/')
    ) {
      this.proxyHttpToBackend(req, res, pathname, parsedUrl.search || '')
      return
    }

    // Serve local static web UI assets
    this.serveStatic(req, res, pathname)
  }

  private serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const rootDir = path.resolve(this.webDir)
    let rel = pathname
    try {
      rel = decodeURIComponent(pathname)
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' })
      res.end('Invalid path')
      return
    }
    const filePath = path.resolve(rootDir, rel.replace(/^\/+/, ''))
    if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' })
      res.end('Forbidden')
      return
    }

    // Check if path exists, is a file, and does not escape rootDir via symlinks
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      let realRoot = rootDir
      let realFile = filePath
      try {
        realRoot = fs.realpathSync(rootDir)
        realFile = fs.realpathSync(filePath)
      } catch {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('Forbidden')
        return
      }
      if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('Forbidden')
        return
      }
      this.sendFile(res, realFile)
      return
    }

    // Single Page Application Fallback: serve index.html for non-asset routes
    const indexPath = path.join(this.webDir, 'index.html')
    if (fs.existsSync(indexPath)) {
      this.sendFile(res, indexPath)
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('Web UI not found. Please build the frontend first (cd web && npm run build).')
  }

  private sendFile(res: http.ServerResponse, filePath: string): void {
    const ext = path.extname(filePath).toLowerCase()
    const contentType = MIME_TYPES[ext] || 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    fs.createReadStream(filePath).pipe(res)
  }

  private proxyHttpToBackend(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    search: string,
  ): void {
    const target = this.targetResolver()
    if (!target) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'service_unavailable', message: 'Backend service is not running or not configured' }))
      return
    }

    const targetPath = (target.basePath ? target.basePath : '') + pathname + search
    const headers = { ...req.headers }
    headers.host = `${target.host}:${target.port}`

    // Align Origin header to match target Host, preserving strict CSRF & Origin checks
    if (headers.origin) {
      headers.origin = `${target.isHttps ? 'https' : 'http'}://${target.host}:${target.port}`
    }

    const transport = target.isHttps ? https : http
    const proxyReq = transport.request(
      {
        host: target.host,
        port: target.port,
        path: targetPath,
        method: req.method,
        headers,
        rejectUnauthorized: !target.allowInsecureTls,
      },
      (targetRes) => {
        // Forward status and headers
        const resHeaders = { ...targetRes.headers }
        res.writeHead(targetRes.statusCode || 500, resHeaders)
        // SSE responses must dispatch their headers immediately so the
        // browser's EventSource enters 'open' at the moment the server
        // considers the stream ready — buffering headers here desyncs the
        // client's reconnect/replay timing.
        if (targetRes.headers['content-type']?.includes('text/event-stream')) {
          res.flushHeaders()
        }
        const isEventStream = (targetRes.headers['content-type'] || '').includes('text/event-stream')
        if (isEventStream && res.socket && targetRes.socket) {
          const entry = { client: res.socket, target: targetRes.socket }
          const cleanup = () => {
            this.activeConnections.delete(entry)
            res.off('close', cleanup)
            targetRes.off('close', cleanup)
            targetRes.off('error', cleanup)
          }
          res.on('close', cleanup)
          targetRes.on('close', cleanup)
          targetRes.on('error', cleanup)
          this.activeConnections.add(entry)
        }
        // If the backend dies or drops mid-response after headers were sent,
        // tear down the downstream socket so fetch() surfaces a network error
        // instead of resolving a truncated/empty 200 OK body.
        const abortDownstream = (err?: Error) => {
          if (!res.writableEnded && !res.destroyed) {
            res.destroy(err)
          }
        }
        targetRes.on('error', abortDownstream)
        targetRes.on('aborted', () => abortDownstream(new Error('Upstream response aborted')))
        targetRes.on('close', () => {
          if (!targetRes.complete && !res.writableEnded && !res.destroyed) {
            abortDownstream(new Error('Upstream response closed prematurely'))
          }
        })
        targetRes.pipe(res)
      },
    )

    proxyReq.on('error', (err) => {
      console.error('[ConnectionProxy] HTTP proxy error:', err.message)
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'bad_gateway', message: `Failed to connect to backend: ${err.message}` }))
      }
    })

    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy()
      }
    })

    req.pipe(proxyReq)
  }

  private handleUpgrade(req: http.IncomingMessage, socket: stream.Duplex, head: Buffer): void {
    const target = this.targetResolver()
    if (!target) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n')
      socket.destroy()
      return
    }

    const reqUrl = req.url || '/'
    const parsedUrl = url.parse(reqUrl)
    const targetPath = (target.basePath ? target.basePath : '') + (parsedUrl.pathname || '/') + (parsedUrl.search || '')

    // Reconstruct HTTP upgrade request line and headers
    const headers = { ...req.headers }
    headers.host = `${target.host}:${target.port}`
    // Crucial for terminal's checkSameOrigin: ensure Origin exactly matches target Host
    headers.origin = `${target.isHttps ? 'https' : 'http'}://${target.host}:${target.port}`

    const sanitizeHeader = (s: string) => s.replace(/[\r\n]+/g, '')
    let requestHeaderLines = `${sanitizeHeader(req.method || 'GET')} ${sanitizeHeader(targetPath)} HTTP/1.1\r\n`
    for (const [key, value] of Object.entries(headers)) {
      const safeKey = sanitizeHeader(key)
      if (Array.isArray(value)) {
        for (const v of value) {
          requestHeaderLines += `${safeKey}: ${sanitizeHeader(v)}\r\n`
        }
      } else if (value !== undefined) {
        requestHeaderLines += `${safeKey}: ${sanitizeHeader(String(value))}\r\n`
      }
    }
    requestHeaderLines += '\r\n'

    const onConnected = (targetSocket: stream.Duplex) => {
      // Send upgrade handshake to target server
      targetSocket.write(requestHeaderLines)
      if (head && head.length > 0) {
        targetSocket.write(head)
      }
      const wsEntry = { client: socket, target: targetSocket }
      const wsCleanup = () => {
        this.activeConnections.delete(wsEntry)
        socket.off('close', wsCleanup)
        targetSocket.off('close', wsCleanup)
        if (!socket.destroyed) socket.destroy()
        if (!targetSocket.destroyed) targetSocket.destroy()
      }
      socket.on('close', wsCleanup)
      targetSocket.on('close', wsCleanup)
      this.activeConnections.add(wsEntry)

      // Bi-directional streaming for WebSocket
      socket.pipe(targetSocket)
      targetSocket.pipe(socket)
    }

    const targetSocket = target.isHttps
      ? tls.connect({ host: target.host, port: target.port, rejectUnauthorized: !target.allowInsecureTls }, () => onConnected(targetSocket))
      : net.connect({ host: target.host, port: target.port }, () => onConnected(targetSocket))

    // Bind error listener synchronously before connect completes so a refused
    // or failed upstream dial never crashes the main process.
    targetSocket.on('error', (err: Error) => {
      console.error('[ConnectionProxy] WebSocket target socket error:', err.message)
      if (!socket.destroyed) {
        if (socket.writable && !targetSocket.writableEnded) {
          try {
            socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
          } catch {
            // Ignore write errors on half-closed sockets.
          }
        }
        socket.destroy()
      }
    })

    socket.on('error', (err: Error) => {
      console.error('[ConnectionProxy] WebSocket client socket error:', err.message)
      targetSocket.destroy()
    })
  }
}

export class ProxyManager {
  private proxies = new Map<string, ConnectionProxy>()
  private pendingStarts = new Map<string, Promise<number>>()
  private webDir: string

  constructor(
    private connectionStore: ConnectionStore,
    private serviceManager: LocalServiceManager,
    customWebDir?: string,
  ) {
    this.webDir = customWebDir || resolveDefaultWebDir()
  }

  private resolveTarget(connId: string): ProxyTarget | null {
    const conn = this.connectionStore.getRawConnection(connId)
    if (!conn) {
      return null
    }
    if (conn.type === 'local') {
      const localPort = this.serviceManager.getPort()
      if (!localPort) return null
      return { host: '127.0.0.1', port: localPort, isHttps: false, basePath: '', allowInsecureTls: false }
    }
    if (conn.type === 'remote' && conn.url) {
      try {
        const parsed = new url.URL(conn.url)
        const isHttps = parsed.protocol === 'https:'
        const port = parsed.port ? parseInt(parsed.port, 10) : (isHttps ? 443 : 80)
        return {
          host: parsed.hostname,
          port,
          isHttps,
          basePath: parsed.pathname.replace(/\/+$/, ''),
          allowInsecureTls: Boolean(conn.allowInsecureTls),
        }
      } catch (e) {
        console.error(`[ProxyManager] Invalid remote URL for ${connId}:`, conn.url, e)
      }
    }
    return null
  }

  public async ensureProxy(connId: string): Promise<number> {
    const existing = this.proxies.get(connId)
    if (existing && existing.getPort() > 0) {
      return existing.getPort()
    }

    const pending = this.pendingStarts.get(connId)
    if (pending) {
      return pending
    }

    const proxy = existing || new ConnectionProxy(() => this.resolveTarget(connId), this.webDir)
    this.proxies.set(connId, proxy)

    const startPromise = proxy.start(0).finally(() => {
      this.pendingStarts.delete(connId)
    })
    this.pendingStarts.set(connId, startPromise)
    return startPromise
  }

  public getPort(connId: string): number | null {
    const port = this.proxies.get(connId)?.getPort()
    return port && port > 0 ? port : null
  }

  public async restartProxy(connId: string): Promise<number> {
    const existing = this.proxies.get(connId)
    if (existing) {
      // Keep the same loopback origin/port so partition cookies/localStorage stay valid,
      // while cutting established SSE/WS tunnels so new requests pick up updated config.
      existing.closeAllConnections()
      if (existing.getPort() > 0) {
        return existing.getPort()
      }
    }
    return this.ensureProxy(connId)
  }

  public async closeProxy(connId: string): Promise<void> {
    const pending = this.pendingStarts.get(connId)
    if (pending) {
      try {
        await pending
      } catch {
        // Ignore startup errors during close
      }
    }
    const existing = this.proxies.get(connId)
    if (!existing) return
    this.proxies.delete(connId)
    await existing.stop()
  }

  public async stopAll(): Promise<void> {
    const ids = [...new Set([...this.proxies.keys(), ...this.pendingStarts.keys()])]
    await Promise.all(ids.map((id) => this.closeProxy(id)))
  }
}
