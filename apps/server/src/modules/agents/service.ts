import { and, eq } from "drizzle-orm";
import { agentConfigs, agentModels, type AppDb } from "../../db/index.ts";
import {
  ACP_ADAPTERS,
  detectAcpBinary,
  isAcpBackend,
  resolveAcpCommand,
  type AcpBackendId,
} from "../../engines/acp/adapters.ts";
import { probeAcpModels, type AcpModelInfo } from "../../engines/acp/models.ts";
import {
  buildPiModelFromSpec,
  getSelectableThinkingLevels,
} from "../../engines/pi/model-config.ts";
import type { ModelConfigService } from "../models/service.ts";

export interface Capabilities {
  streaming: boolean;
  sessionDiscovery: boolean;
  sessionContinue: boolean;
  stop: boolean;
  interrupt: boolean;
  modelSelection: boolean;
  toolCallEvents: boolean;
  toolConfirmation: boolean;
  sessionHistory: boolean;
  rawEvents: boolean;
  sessionPrewarm?: boolean;
  sessionReference?: boolean;
  planMode?: boolean;
}

export interface AgentBackendDto {
  backend: string;
  capabilities: Capabilities;
  enabled: boolean;
  label: string;
  order: number;
  tone?: string;
  color?: string;
  shortName?: string;
}

export interface AgentDto {
  backend: string;
  enabled: boolean;
  path: string;
  pathSource: "auto" | "manual" | "none" | "embedded";
  available: boolean;
  mode?: string;
  modes?: string[];
  version?: string;
  checkedAt?: string;
  idleTimeoutMinutes?: number;
  supportsIdleTimeout?: boolean;
  defaultMaxTurnSteps?: number;
  permissionMode?: string;
  permissionModes?: string[];
  historyMode?: string;
  historyModes?: string[];
  subagentModels?: Record<string, string>;
  sessionDataOwner?: boolean;
  supportsUsage?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  variants?: string[];
  reasoning?: boolean;
  thinkingLevels?: string[];
  defaultThinkingLevel?: string;
  contextLimit?: number;
  supportsImages?: boolean;
  enabled?: boolean;
}

export const ALL_BACKENDS = ["builtin", "opencode", "agy"] as const;
export type KnownBackend = (typeof ALL_BACKENDS)[number];

export function isKnownBackend(b: string): b is KnownBackend {
  return b === "builtin" || b === "opencode" || b === "agy";
}

export function getBackendCapabilities(backend: string): Capabilities {
  return {
    streaming: true,
    sessionDiscovery: true,
    sessionContinue: true,
    stop: true,
    interrupt: true,
    modelSelection: true,
    toolCallEvents: true,
    toolConfirmation: true,
    sessionHistory: true,
    rawEvents: false,
    sessionPrewarm: true,
    sessionReference: true,
    planMode: backend === "builtin",
  };
}

export class AgentRegistryService {
  constructor(
    private appDb: AppDb,
    private modelConfig: ModelConfigService,
  ) {}

  getConfigRow(backend: string) {
    const existing = this.appDb.db
      .select()
      .from(agentConfigs)
      .where(eq(agentConfigs.backend, backend))
      .get();
    if (existing) return existing;
    const now = new Date().toISOString();
    return this.appDb.db
      .insert(agentConfigs)
      .values({
        backend,
        enabled: backend === "builtin",
        path: "",
        mode: backend === "builtin" ? "embedded" : "acp",
        idleTimeoutMinutes: 30,
        permissionMode: "default",
        historyMode: "auto",
        subagentModelsJson: "{}",
        updatedAt: now,
      })
      .returning()
      .get();
  }

  private updateConfigRow(
    backend: string,
    patch: Partial<typeof agentConfigs.$inferInsert>,
  ) {
    this.getConfigRow(backend);
    this.appDb.db
      .update(agentConfigs)
      .set({ ...patch, updatedAt: new Date().toISOString() })
      .where(eq(agentConfigs.backend, backend))
      .run();
  }

  async getAgentDto(backend: KnownBackend): Promise<AgentDto> {
    const row = this.getConfigRow(backend);
    let subagentModels: Record<string, string> = {};
    try {
      subagentModels = JSON.parse(row.subagentModelsJson);
    } catch {
      subagentModels = {};
    }

    if (backend === "builtin") {
      return {
        backend: "builtin",
        enabled: row.enabled,
        path: "",
        pathSource: "embedded",
        available: true,
        version: "Pi SDK 1.11.0",
        checkedAt: row.updatedAt,
        permissionMode: row.permissionMode || "default",
        permissionModes: ["default", "auto", "bypass"],
        subagentModels,
        sessionDataOwner: true,
        supportsUsage: false,
      };
    }

    const resolved = resolveAcpCommand(backend, row.path);
    return {
      backend,
      enabled: row.enabled,
      path: resolved.pathSource === "none" ? row.path : resolved.command,
      pathSource: resolved.pathSource,
      available: resolved.pathSource !== "none",
      mode: "acp",
      modes: ["acp"],
      checkedAt: row.updatedAt,
      idleTimeoutMinutes: row.idleTimeoutMinutes,
      supportsIdleTimeout: true,
      permissionMode: row.permissionMode || "default",
      permissionModes: ["default", "auto", "bypass"],
      historyMode: row.historyMode || "auto",
      historyModes: ["auto", "platform"],
      subagentModels,
      sessionDataOwner: false,
      supportsUsage: false,
    };
  }

  async listAgents(): Promise<AgentDto[]> {
    return Promise.all(ALL_BACKENDS.map((b) => this.getAgentDto(b)));
  }

  listBackends(): AgentBackendDto[] {
    return ALL_BACKENDS.map((backend) => {
      const cfg = this.getConfigRow(backend);
      if (backend === "builtin") {
        return {
          backend: "builtin",
          capabilities: getBackendCapabilities("builtin"),
          enabled: cfg.enabled,
          label: "内置助手",
          order: 10,
          tone: "primary",
          color: "#10b981",
          shortName: "PI",
        };
      }
      const spec = ACP_ADAPTERS[backend];
      return {
        backend: spec.id,
        capabilities: getBackendCapabilities(spec.id),
        enabled: cfg.enabled,
        label: spec.label,
        order: spec.order,
        tone: "info",
        color: spec.color,
        shortName: spec.shortName,
      };
    });
  }

  async setEnabled(backend: KnownBackend, enabled: boolean): Promise<AgentDto> {
    this.updateConfigRow(backend, { enabled });
    return this.getAgentDto(backend);
  }

  async setPath(backend: KnownBackend, path: string): Promise<AgentDto> {
    this.updateConfigRow(backend, { path: path.trim() });
    return this.getAgentDto(backend);
  }

  async setMode(backend: KnownBackend, mode: string): Promise<AgentDto> {
    this.updateConfigRow(backend, { mode: mode.trim() });
    return this.getAgentDto(backend);
  }

  async setIdleTimeout(backend: KnownBackend, minutes: number): Promise<AgentDto> {
    this.updateConfigRow(backend, { idleTimeoutMinutes: Math.max(1, Math.min(240, minutes)) });
    return this.getAgentDto(backend);
  }

  async setPermissionMode(backend: KnownBackend, mode: string): Promise<AgentDto> {
    this.updateConfigRow(backend, { permissionMode: mode.trim() });
    return this.getAgentDto(backend);
  }

  async setHistoryMode(backend: KnownBackend, mode: string): Promise<AgentDto> {
    this.updateConfigRow(backend, { historyMode: mode.trim() });
    return this.getAgentDto(backend);
  }

  async setSubagentModels(
    backend: KnownBackend,
    subagentModels: Record<string, string>,
  ): Promise<AgentDto> {
    this.updateConfigRow(backend, { subagentModelsJson: JSON.stringify(subagentModels) });
    return this.getAgentDto(backend);
  }

  async detect(backend: KnownBackend) {
    if (backend === "builtin") {
      return {
        backend: "builtin",
        status: "ok" as const,
        path: "embedded",
        version: "Pi SDK 1.11.0",
      };
    }
    const cfg = this.getConfigRow(backend);
    const res = await detectAcpBinary(backend, cfg.path);
    return {
      backend,
      status: res.available ? ("ok" as const) : ("error" as const),
      path: res.path || undefined,
      version: res.version,
      error: res.error,
    };
  }

  async diagnostics() {
    const results = [];
    for (const backend of ALL_BACKENDS) {
      if (backend === "builtin") {
        const models = this.listBackendModels("builtin").models;
        results.push({
          backend: "builtin",
          status: models.length > 0 ? "ok" : "warning",
          version: "Pi SDK 1.11.0",
          capabilities: getBackendCapabilities("builtin"),
          checks: [
            {
              kind: "adapter",
              status: "ok",
              message: "内置 Pi SDK 引擎运行正常",
            },
            {
              kind: "api",
              status: models.length > 0 ? "ok" : "warning",
              message:
                models.length > 0
                  ? `已配置 ${models.length} 个可用模型`
                  : "尚未配置模型服务，请在「模型管理」中添加",
            },
          ],
        });
      } else {
        const cfg = this.getConfigRow(backend);
        const det = await detectAcpBinary(backend, cfg.path);
        const cached = this.listBackendModels(backend);
        results.push({
          backend,
          status: det.available ? "ok" : "error",
          version: det.version,
          capabilities: getBackendCapabilities(backend),
          checks: [
            {
              kind: "executable",
              status: det.available ? "ok" : "error",
              message: det.available
                ? `已检测到可执行文件: ${det.path}`
                : det.error || `未找到 ${backend} 可执行文件`,
            },
            {
              kind: "adapter",
              status: cached.models.length > 0 ? "ok" : "warning",
              message:
                cached.models.length > 0
                  ? `已同步 ${cached.models.length} 个模型`
                  : "尚未同步模型，请点击刷新模型按钮",
            },
          ],
        });
      }
    }
    return { diagnostics: results };
  }

  listBackendModels(backend: string): { models: ModelInfo[]; updatedAt: string | null } {
    if (backend === "builtin") {
      const svcs = this.modelConfig.listServices();
      const out: ModelInfo[] = [];
      for (const s of svcs) {
        for (const m of s.models) {
          if (m.modelType !== "llm") continue;
          const piModel = buildPiModelFromSpec({
            id: m.modelId,
            name: m.name,
            provider: s.name,
            baseUrl: s.baseUrl,
            api: m.api,
            reasoning: m.reasoning,
            supportsImage: m.supportsImage,
            contextTokens: m.contextTokens,
            outputTokens: m.outputTokens,
            thinkingLevelMap: m.thinkingLevelMap,
            compat: m.compat,
          });
          const thinkingLevels = getSelectableThinkingLevels(piModel);
          out.push({
            id: `${s.name}/${m.modelId}`,
            name: m.name,
            provider: s.name,
            reasoning: Boolean(m.reasoning),
            ...(thinkingLevels.length > 0 ? { thinkingLevels, variants: thinkingLevels } : {}),
            ...(m.defaultThinkingLevel ? { defaultThinkingLevel: m.defaultThinkingLevel } : {}),
            contextLimit: m.contextTokens,
            supportsImages: m.supportsImage,
            enabled: m.usable,
          });
        }
      }
      return { models: out, updatedAt: new Date().toISOString() };
    }

    const rows = this.appDb.db
      .select()
      .from(agentModels)
      .where(eq(agentModels.backend, backend))
      .all();

    if (rows.length === 0) {
      return { models: [], updatedAt: null };
    }
    let latest = rows[0].updatedAt;
    const out: ModelInfo[] = rows.map((r) => {
      if (r.updatedAt > latest) latest = r.updatedAt;
      let variants: string[] = [];
      try {
        variants = JSON.parse(r.variantsJson);
      } catch {
        variants = [];
      }
      return {
        id: r.modelId,
        name: r.name,
        provider: r.provider,
        ...(variants.length > 0 ? { variants } : {}),
        ...(r.contextLimit ? { contextLimit: r.contextLimit } : {}),
        supportsImages: r.supportsImages,
        enabled: r.enabled,
      };
    });
    return { models: out, updatedAt: latest };
  }

  async refreshBackendModels(
    backend: KnownBackend,
    probeOverride?: (b: AcpBackendId) => Promise<AcpModelInfo[]>,
  ): Promise<{ models: ModelInfo[]; updatedAt: string | null }> {
    if (backend === "builtin") {
      return this.listBackendModels("builtin");
    }
    if (!isAcpBackend(backend)) {
      throw new Error(`Unsupported backend: ${backend}`);
    }

    const cfg = this.getConfigRow(backend);
    const existingRows = this.appDb.db
      .select()
      .from(agentModels)
      .where(eq(agentModels.backend, backend))
      .all();
    const existingEnabled = new Map(existingRows.map((r) => [r.modelId, r.enabled]));

    const discovered = probeOverride
      ? await probeOverride(backend)
      : await probeAcpModels(backend, { customPath: cfg.path || undefined });

    const now = new Date().toISOString();
    this.appDb.db.delete(agentModels).where(eq(agentModels.backend, backend)).run();

    for (const m of discovered) {
      this.appDb.db
        .insert(agentModels)
        .values({
          backend,
          modelId: m.id,
          name: m.name,
          provider: m.provider,
          variantsJson: JSON.stringify(m.variants ?? []),
          contextLimit: m.contextLimit ?? null,
          supportsImages: Boolean(m.supportsImages),
          enabled: existingEnabled.has(m.id) ? Boolean(existingEnabled.get(m.id)) : true,
          updatedAt: now,
        })
        .run();
    }

    return this.listBackendModels(backend);
  }

  patchBackendModel(
    backend: string,
    modelId: string,
    patch: { enabled?: boolean; name?: string; contextLimit?: number; supportsImages?: boolean },
  ): ModelInfo | null {
    const existing = this.appDb.db
      .select()
      .from(agentModels)
      .where(and(eq(agentModels.backend, backend), eq(agentModels.modelId, modelId)))
      .get();
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(agentModels)
      .set({
        enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
        name: patch.name !== undefined ? patch.name : existing.name,
        contextLimit: patch.contextLimit !== undefined ? patch.contextLimit : existing.contextLimit,
        supportsImages:
          patch.supportsImages !== undefined ? patch.supportsImages : existing.supportsImages,
        updatedAt: now,
      })
      .where(and(eq(agentModels.backend, backend), eq(agentModels.modelId, modelId)))
      .returning()
      .get();

    let variants: string[] = [];
    try {
      variants = JSON.parse(updated.variantsJson);
    } catch {
      variants = [];
    }
    return {
      id: updated.modelId,
      name: updated.name,
      provider: updated.provider,
      ...(variants.length > 0 ? { variants } : {}),
      ...(updated.contextLimit ? { contextLimit: updated.contextLimit } : {}),
      supportsImages: updated.supportsImages,
      enabled: updated.enabled,
    };
  }

  setAllBackendModelsEnabled(backend: string, enabled: boolean) {
    this.appDb.db
      .update(agentModels)
      .set({ enabled, updatedAt: new Date().toISOString() })
      .where(eq(agentModels.backend, backend))
      .run();
    return this.listBackendModels(backend);
  }
}
