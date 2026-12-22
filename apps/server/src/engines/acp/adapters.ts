import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnCompat, whichBinary } from "../../infra/runtime.ts";

export type AcpBackendId = "opencode" | "agy";

export interface AcpAdapterSpec {
  id: AcpBackendId;
  label: string;
  shortName: string;
  color: string;
  order: number;
  defaultCommand: string;
  acpArgs: string[];
  envPassthrough?: Record<string, string>;
}

export const ACP_ADAPTERS: Record<AcpBackendId, AcpAdapterSpec> = {
  opencode: {
    id: "opencode",
    label: "OpenCode",
    shortName: "OC",
    color: "#3b82f6",
    order: 20,
    defaultCommand: "opencode",
    acpArgs: ["acp"],
  },
  agy: {
    id: "agy",
    label: "Antigravity (AGY)",
    shortName: "AGY",
    color: "#8b5cf6",
    order: 30,
    defaultCommand: "agy",
    acpArgs: ["acp", "--stdio"],
  },
};

export function isAcpBackend(backend: string): backend is AcpBackendId {
  return backend === "opencode" || backend === "agy";
}

export function resolveAcpCommand(
  backend: AcpBackendId,
  customPath?: string,
): { command: string; args: string[]; pathSource: "auto" | "manual" | "none" } {
  const spec = ACP_ADAPTERS[backend];
  const trimmed = customPath?.trim() ?? "";
  if (trimmed) {
    return { command: trimmed, args: [...spec.acpArgs], pathSource: "manual" };
  }
  const found = whichBinary(spec.defaultCommand);
  if (found) {
    return { command: found, args: [...spec.acpArgs], pathSource: "auto" };
  }
  return { command: spec.defaultCommand, args: [...spec.acpArgs], pathSource: "none" };
}

/**
 * Mirrors legacy internal/providers/agy/process.go EnsureWorkspaceTrusted:
 * Ensures `cleanDir` is listed in ~/.gemini/antigravity-cli/settings.json -> trustedWorkspaces
 * so `agy acp --stdio` does not hang or fail on untrusted directory prompts.
 */
export function ensureAgyWorkspaceTrusted(dir: string): void {
  if (!dir) return;
  const cleanDir = resolve(dir);
  const settingsPath = join(homedir(), ".gemini", "antigravity-cli", "settings.json");

  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      const raw = readFileSync(settingsPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        settings = parsed as Record<string, unknown>;
      }
    } catch {
      settings = {};
    }
  }

  const list = Array.isArray(settings.trustedWorkspaces)
    ? settings.trustedWorkspaces.filter((x): x is string => typeof x === "string")
    : [];

  if (list.includes(cleanDir)) return;

  list.push(cleanDir);
  settings.trustedWorkspaces = list;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

export interface BinaryDetectionResult {
  backend: string;
  available: boolean;
  path: string;
  pathSource: "auto" | "manual" | "none";
  version?: string;
  error?: string;
}

export async function detectAcpBinary(
  backend: AcpBackendId,
  customPath?: string,
): Promise<BinaryDetectionResult> {
  const resolved = resolveAcpCommand(backend, customPath);
  if (resolved.pathSource === "none") {
    return {
      backend,
      available: false,
      path: "",
      pathSource: "none",
      error: `未在 PATH 中找到 ${ACP_ADAPTERS[backend].defaultCommand} 可执行文件`,
    };
  }
  if (resolved.pathSource === "manual" && !existsSync(resolved.command)) {
    return {
      backend,
      available: false,
      path: resolved.command,
      pathSource: "manual",
      error: `指定的路径不存在: ${resolved.command}`,
    };
  }

  try {
    const proc = spawnCompat([resolved.command, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 5000);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    const out = (stdout || stderr).trim().split("\n")[0]?.trim() ?? "";
    if (exitCode !== 0 && !out) {
      return {
        backend,
        available: false,
        path: resolved.command,
        pathSource: resolved.pathSource,
        error: `执行 --version 失败 (exit ${exitCode})`,
      };
    }
    return {
      backend,
      available: true,
      path: resolved.command,
      pathSource: resolved.pathSource,
      version: out || "unknown",
    };
  } catch (err) {
    return {
      backend,
      available: false,
      path: resolved.command,
      pathSource: resolved.pathSource,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
