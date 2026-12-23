/**
 * Zero-native-addon cross-platform process tree termination.
 * Unix: kills negative process group ID (requires detached spawn).
 * Windows: delegates to built-in `taskkill /T /F /PID`.
 */
import { spawnCompat } from "./runtime.ts";

export function killProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      spawnCompat(["taskkill", "/T", "/F", "/PID", String(pid)], {
        stdout: "ignore",
        stderr: "ignore",
      });
    } catch {
      // ignore
    }
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // ignore
    }
  }
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    const proc = spawnCompat(["taskkill", "/T", "/F", "/PID", String(pid)], {
      stdout: "ignore",
      stderr: "ignore",
    });
    await proc.exited;
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
}
