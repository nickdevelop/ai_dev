import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

export interface LocalServiceOptions {
  resourcesDir: string;
  dataDir: string;
  webDistDir: string;
  devBinaryPath?: string;
}

export function resolveSidecarBinaryName(platform = process.platform, arch = process.arch): string {
  if (platform === "win32") return "platform-windows-x64.exe";
  return arch === "arm64" ? "platform-linux-arm64" : "platform-linux-x64";
}

export function resolveSidecarPath(options: { resourcesDir: string; devBinaryPath?: string }): string {
  const packaged = join(
    options.resourcesDir,
    "sidecar",
    process.platform === "win32" ? "platform.exe" : "platform"
  );
  if (existsSync(packaged)) return packaged;
  if (options.devBinaryPath && existsSync(options.devBinaryPath)) return options.devBinaryPath;
  const fallback = join(options.resourcesDir, resolveSidecarBinaryName());
  return fallback;
}

export function allocateFreePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    (srv as unknown as { on(ev: string, fn: (err: Error) => void): void }).on("error", reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

export class LocalServiceManager {
  private child: ChildProcess | null = null;
  private baseUrl: string | null = null;

  constructor(private readonly options: LocalServiceOptions) {}

  getUrl(): string | null {
    return this.baseUrl;
  }

  async start(): Promise<string> {
    if (this.baseUrl && this.child && !this.child.killed) {
      return this.baseUrl;
    }

    const binary = resolveSidecarPath({
      resourcesDir: this.options.resourcesDir,
      devBinaryPath: this.options.devBinaryPath,
    });
    if (!existsSync(binary)) {
      throw new Error(`Sidecar binary not found at: ${binary}`);
    }

    const port = await allocateFreePort("127.0.0.1");
    const url = `http://127.0.0.1:${port}`;

    this.child = spawn(binary, [], {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        DATA_DIR: this.options.dataDir,
        WEB_DIST_DIR: this.options.webDistDir,
      },
      stdio: "pipe",
      windowsHide: true,
    });

    await this.waitForHealth(url, 15_000);
    this.baseUrl = url;
    return url;
  }

  private async waitForHealth(url: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${url}/api/health`);
        if (res.ok) return;
      } catch {
        // Retry until ready
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for sidecar health at ${url}`);
  }

  async stop(): Promise<void> {
    const proc = this.child;
    this.child = null;
    this.baseUrl = null;
    if (!proc?.pid) return;

    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true });
      return;
    }

    try {
      proc.kill("SIGTERM");
    } catch {
      // Ignore already exited
    }
  }
}
