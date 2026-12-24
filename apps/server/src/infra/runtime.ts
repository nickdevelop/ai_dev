import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { accessSync, constants, createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { Readable } from "node:stream";

export const isBun = typeof globalThis.Bun !== "undefined";

export function getRuntimeName(): "bun" | "node" {
  return isBun ? "bun" : "node";
}

export function getRuntimeVersion(): string {
  return isBun ? globalThis.Bun.version : process.versions.node;
}

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".scss": "text/x-scss; charset=utf-8",
  ".vue": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".go": "text/x-go; charset=utf-8",
  ".rs": "text/x-rust; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

export function guessContentType(filePath: string): string {
  return MIME_MAP[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/**
 * Returns a Web Response backed by a local file, using Bun.file on Bun
 * and streaming node:fs createReadStream on Node/Electron (avoids loading large files into RAM).
 */
export function fileResponse(filePath: string, contentType?: string, extraHeaders?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    "Content-Type": contentType ?? guessContentType(filePath),
    ...(extraHeaders ?? {}),
  };
  if (isBun) {
    const file = globalThis.Bun.file(filePath);
    if (!("Content-Length" in headers) && !("content-length" in headers) && Number.isFinite(file.size)) {
      headers["Content-Length"] = String(file.size);
    }
    return new Response(file, { headers });
  }
  if (!("Content-Length" in headers) && !("content-length" in headers)) {
    const st = statSync(filePath);
    headers["Content-Length"] = String(st.size);
  }
  const webStream = Readable.toWeb(createReadStream(filePath)) as unknown as BodyInit;
  return new Response(webStream, { headers });
}

/**
 * Cross-runtime PATH lookup equivalent to Bun.which().
 */
export function whichBinary(cmd: string): string | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  if (isBun) {
    return globalThis.Bun.which(trimmed);
  }
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    try {
      accessSync(trimmed, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      return trimmed;
    } catch {
      return null;
    }
  }
  const pathEnv = process.env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = pathEnv.split(sep).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, trimmed + ext);
      if (!existsSync(candidate)) continue;
      try {
        accessSync(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * Cross-runtime password hashing:
 * - On Bun: argon2id via Bun.password.hash (compatible with existing DBs)
 * - On Node/Electron: scrypt ($scrypt$<saltHex>$<hashHex>)
 */
export async function hashPassword(password: string): Promise<string> {
  if (isBun) {
    return globalThis.Bun.password.hash(password, { algorithm: "argon2id" });
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64);
  return `$scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith("$scrypt$")) {
    const parts = stored.split("$");
    if (parts.length !== 4) return false;
    const salt = Buffer.from(parts[2], "hex");
    const expected = Buffer.from(parts[3], "hex");
    const derived = await scryptAsync(password, salt, expected.length);
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  }
  if (isBun) {
    return globalThis.Bun.password.verify(password, stored);
  }
  throw new Error(
    "Stored password hash uses argon2id, which requires the Bun runtime. Reset password or run via Bun.",
  );
}

export interface CompatStdin {
  write: (chunk: string | Uint8Array) => number | Promise<number>;
  flush: () => void | Promise<void>;
  end: () => void;
}

export interface CompatSubprocess {
  pid: number;
  stdin: CompatStdin;
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  exited: Promise<number>;
  kill: (signal?: NodeJS.Signals | number) => void;
}

export interface CompatSpawnOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: "pipe" | "ignore";
  stdout?: "pipe" | "ignore";
  stderr?: "pipe" | "ignore";
  detached?: boolean;
}

/**
 * Cross-runtime subprocess wrapper with Bun.spawn-compatible shape.
 * Uses Bun.spawn on Bun and node:child_process.spawn on Node/Electron.
 */
export function spawnCompat(cmd: string[], opts: CompatSpawnOptions = {}): CompatSubprocess {
  if (isBun) {
    return globalThis.Bun.spawn(cmd, opts) as unknown as CompatSubprocess;
  }
  const [command, ...args] = cmd;
  const child: ChildProcess = spawn(command, args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: opts.detached,
    stdio: [opts.stdin ?? "ignore", opts.stdout ?? "ignore", opts.stderr ?? "ignore"],
    windowsHide: true,
  });

  const exited = new Promise<number>((resolve) => {
    const emitter = child as unknown as {
      once: (event: string, listener: (...args: unknown[]) => void) => void;
    };
    emitter.once("close", (code: unknown) => resolve(typeof code === "number" ? code : 0));
    emitter.once("error", () => resolve(1));
  });

  const stdin: CompatStdin = {
    write(chunk) {
      if (!child.stdin) return 0;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      child.stdin.write(buf);
      return buf.byteLength;
    },
    flush() {
      // node streams auto-flush
    },
    end() {
      child.stdin?.end();
    },
  };

  const stdout =
    child.stdout && opts.stdout === "pipe"
      ? (Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>)
      : null;
  const stderr =
    child.stderr && opts.stderr === "pipe"
      ? (Readable.toWeb(child.stderr) as unknown as ReadableStream<Uint8Array>)
      : null;

  return {
    pid: child.pid ?? 0,
    stdin,
    stdout,
    stderr,
    exited,
    kill: (sig) => {
      try {
        child.kill(sig);
      } catch {
        // Ignore already exited
      }
    },
  };
}

export interface CompatServer {
  hostname: string;
  port: number;
  stop: () => void;
}

/**
 * Serves a Web Fetch handler (such as Hono's app.fetch) on either Bun.serve
 * or node:http (for Electron's built-in Node.js runtime).
 */
export async function serveApp(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  opts: { hostname: string; port: number; idleTimeout?: number },
): Promise<CompatServer> {
  if (isBun) {
    const srv = globalThis.Bun.serve({
      hostname: opts.hostname,
      port: opts.port,
      idleTimeout: opts.idleTimeout ?? 255,
      fetch: fetchHandler,
    });
    return {
      hostname: srv.hostname ?? opts.hostname,
      port: srv.port ?? opts.port,
      stop: () => srv.stop(),
    };
  }

  const nodeServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const protocol = "http";
      const host = req.headers.host ?? `${opts.hostname}:${opts.port}`;
      const url = `${protocol}://${host}${req.url ?? "/"}`;
      const method = req.method ?? "GET";

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else {
          headers.set(k, v);
        }
      }

      const hasBody = method !== "GET" && method !== "HEAD";
      const webReq = new Request(url, {
        method,
        headers,
        body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
        ...(hasBody ? ({ duplex: "half" } as RequestInit) : {}),
      });

      const webRes = await fetchHandler(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") {
          const prev = res.getHeader("set-cookie");
          if (!prev) res.setHeader("set-cookie", [value]);
          else if (Array.isArray(prev)) res.setHeader("set-cookie", [...prev, value]);
          else res.setHeader("set-cookie", [String(prev), value]);
        } else {
          res.setHeader(key, value);
        }
      });

      if (!webRes.body) {
        res.end();
        return;
      }

      const reader = webRes.body.getReader();
      const onClose = () => {
        reader.cancel().catch(() => {});
      };
      req.once("close", onClose);

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.writableEnded) {
            res.write(value);
          }
        }
      } finally {
        req.off("close", onClose);
        if (!res.writableEnded) res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ code: "internal_error", detail: String(err) }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    nodeServer.once("error", reject);
    nodeServer.listen(opts.port, opts.hostname, () => resolve());
  });

  const addr = nodeServer.address();
  const actualPort = addr && typeof addr !== "string" ? addr.port : opts.port;

  return {
    hostname: opts.hostname,
    port: actualPort,
    stop: () => {
      nodeServer.close();
    },
  };
}
