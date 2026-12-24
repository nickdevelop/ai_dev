import { ClientApp, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { tmpdir } from "node:os";
import { killProcessTree } from "../../infra/process-tree.ts";
import { spawnCompat } from "../../infra/runtime.ts";
import {
  ensureAgyWorkspaceTrusted,
  resolveAcpCommand,
  type AcpBackendId,
} from "./adapters.ts";

export interface AcpModelInfo {
  id: string;
  name: string;
  provider: string;
  variants?: string[];
  contextLimit?: number;
  supportsImages?: boolean;
  enabled: boolean;
}

interface ConfigOptionChoice {
  value?: string;
  name?: string;
  description?: string;
  group?: string;
  options?: ConfigOptionChoice[];
}

interface AcpConfigOption {
  id?: string;
  category?: string;
  name?: string;
  options?: ConfigOptionChoice[];
}

function flattenOptions(
  opts: ConfigOptionChoice[] | undefined,
  defaultGroup: string,
): Array<{ value: string; name: string; provider: string }> {
  if (!Array.isArray(opts)) return [];
  const result: Array<{ value: string; name: string; provider: string }> = [];
  for (const item of opts) {
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item.options)) {
      const groupName = item.name || item.group || defaultGroup;
      for (const child of item.options) {
        if (child?.value) {
          result.push({
            value: child.value,
            name: child.name || child.value,
            provider: groupName,
          });
        }
      }
    } else if (item.value) {
      const slashIdx = item.value.indexOf("/");
      const inferredProvider =
        slashIdx > 0 ? item.value.slice(0, slashIdx) : item.group || defaultGroup;
      result.push({
        value: item.value,
        name: item.name || item.value,
        provider: inferredProvider,
      });
    }
  }
  return result;
}

export function extractModelsFromSessionResponse(
  sessionRes: Record<string, unknown>,
  backend: string,
): AcpModelInfo[] {
  const configOptions = Array.isArray(sessionRes.configOptions)
    ? (sessionRes.configOptions as AcpConfigOption[])
    : [];

  let modelOpt: AcpConfigOption | undefined;
  let thoughtOpt: AcpConfigOption | undefined;

  for (const opt of configOptions) {
    if (!opt) continue;
    if (opt.category === "model" || opt.id === "model") {
      modelOpt = opt;
    } else if (
      opt.category === "thought_level" ||
      opt.id === "thought_level" ||
      opt.id === "reasoning_effort"
    ) {
      thoughtOpt = opt;
    }
  }

  const variants = thoughtOpt
    ? flattenOptions(thoughtOpt.options, backend).map((o) => o.value)
    : [];

  const extracted: AcpModelInfo[] = [];
  const seen = new Set<string>();

  if (modelOpt) {
    for (const item of flattenOptions(modelOpt.options, backend)) {
      if (seen.has(item.value)) continue;
      seen.add(item.value);
      extracted.push({
        id: item.value,
        name: item.name,
        provider: item.provider,
        ...(variants.length > 0 ? { variants } : {}),
        enabled: true,
      });
    }
  }

  if (extracted.length === 0 && sessionRes.models && typeof sessionRes.models === "object") {
    const modelsObj = sessionRes.models as {
      availableModels?: Array<{ modelId?: string; id?: string; name?: string; provider?: string }>;
    };
    const avail = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
    for (const m of avail) {
      const id = m.modelId || m.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const slash = id.indexOf("/");
      extracted.push({
        id,
        name: m.name || id,
        provider: m.provider || (slash > 0 ? id.slice(0, slash) : backend),
        ...(variants.length > 0 ? { variants } : {}),
        enabled: true,
      });
    }
  }

  return extracted;
}

export async function probeAcpModels(
  backend: AcpBackendId,
  options?: {
    cwd?: string;
    customPath?: string;
    commandOverride?: { command: string; args: string[] };
    timeoutMs?: number;
  },
): Promise<AcpModelInfo[]> {
  const cwd = options?.cwd || tmpdir();
  if (backend === "agy") {
    ensureAgyWorkspaceTrusted(cwd);
  }

  let command: string;
  let args: string[];
  if (options?.commandOverride) {
    command = options.commandOverride.command;
    args = options.commandOverride.args;
  } else {
    const resolved = resolveAcpCommand(backend, options?.customPath);
    if (resolved.pathSource === "none") {
      throw new Error(`未找到 ${backend} 可执行文件，请在设置中配置路径或安装 CLI`);
    }
    command = resolved.command;
    args = resolved.args;
  }

  const proc = spawnCompat([command, ...args], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
    env: { ...process.env },
  });

  const timeoutMs = options?.timeoutMs ?? 20_000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });
    if (!proc.stdout) {
      throw new Error(`${backend} ACP stdout pipe unavailable`);
    }
    const stream = ndJsonStream(writable, proc.stdout);

    const client = new ClientApp();
    client.onNotification("session/update", () => {});
    client.onRequest("session/request_permission", async () => ({
      outcome: { outcome: "cancelled" as const },
    }));

    const work = client.connectWith(stream, async (ctx) => {
      await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "dev-platform", version: "2.0.0" },
        clientCapabilities: {},
      });
      const sessionRes = (await ctx.request("session/new", {
        cwd,
        mcpServers: [],
      })) as unknown as Record<string, unknown>;
      return extractModelsFromSessionResponse(sessionRes, backend);
    });

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${backend} ACP 模型同步超时 (${timeoutMs}ms)`)),
        timeoutMs,
      );
    });

    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (proc.pid) {
      await killProcessTree(proc.pid).catch(() => {});
    }
  }
}
