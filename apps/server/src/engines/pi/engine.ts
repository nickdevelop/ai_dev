import { join } from "node:path";
import type { FileDiffInfo, ModelThinkingLevel, ToolKind, ToolStatus } from "@dev-platform/shared";
import { Agent, type AgentEvent, type AgentMessage, type StreamFn } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, InMemoryCredentialStore, type Message, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  DefaultResourceLoader,
  type FileEntry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { BlobStore } from "../../db/blobs.ts";
import type { AppDb } from "../../db/index.ts";
import type { McpCallContext, McpService } from "../../modules/mcp/service.ts";
import type { ModelConfigService } from "../../modules/models/service.ts";
import type { InteractionCoordinator } from "../elicitation.ts";
import { toEngineImageBlocks, type ImageAttachmentInput } from "../images.ts";
import {
  buildPiModelFromSpec,
  getLastRecordedThinkingLevel,
  inferProviderProtocol,
  normalizeThinkingLevel,
  resolveEffectiveThinkingLevel,
} from "./model-config.ts";
import { SqlitePiSessionStore } from "./session-store.ts";
import { createProviderStreamFn } from "./stream-bridge.ts";
import { extractPiResultDiffs, ToolCallAggregator } from "../tool-normalize.ts";

export interface PiHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface SessionTokenStats {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  total: number;
  cost?: { amount: number; currency: string } | number;
}

export interface LifecycleEventPayload {
  state: string;
  detail?: string;
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    reasoning?: number;
  };
  contextLimit?: number;
  contextUsed?: number | null;
  sessionStats?: SessionTokenStats;
}

export interface PiTurnEvent {
  type: "thinking" | "message" | "tool_call" | "tool_result" | "interaction" | "lifecycle" | "error";
  text?: string;
  final?: boolean;
  durationMs?: number;
  callId?: string;
  name?: string;
  title?: string;
  kind?: ToolKind;
  targets?: string[];
  input?: unknown;
  output?: string;
  isError?: boolean;
  status?: ToolStatus;
  metadata?: { files?: FileDiffInfo[] };
  model?: { id: string; provider: string; variant?: string };
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  lifecycle?: LifecycleEventPayload;
  interaction?: {
    id: string;
    kind: "permission" | "form";
    phase: "requested" | "resolved";
    form?: { id: string; sessionId: string; title: string; fields?: unknown };
  };
  message?: string;
}

export interface PiRunRequest {
  mode: "pi-chat" | "pi-code";
  sessionId: string;
  cwd?: string;
  prompt: string;
  images?: ImageAttachmentInput[];
  modelSelector?: number | string;
  thinkingLevel?: string;
  systemPrompt?: string;
  enableMcp?: boolean;
  enabledMcpServers?: string[];
  mcpContext?: McpCallContext;
  history: PiHistoryMessage[];
  signal: AbortSignal;
  interactions?: InteractionCoordinator;
  onEvent: (ev: PiTurnEvent) => void;
}

export interface PiRunResult {
  text: string;
  reasoning: string;
  thinkingLevel?: ModelThinkingLevel;
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

export interface PiEngineOptions {
  dataDir: string;
  appDb?: AppDb;
  modelConfig: ModelConfigService;
  mcp?: McpService;
  blobs: BlobStore;
  fetcher?: typeof fetch;
  customStreamFn?: StreamFn;
  homeDir?: string;
}

function toAgentMessages(history: PiHistoryMessage[]): AgentMessage[] {
  const now = Date.now();
  const out: Message[] = [];
  for (const item of history) {
    if (!item.text) continue;
    if (item.role === "user") {
      out.push({ role: "user", content: item.text, timestamp: now });
    } else {
      out.push({
        role: "assistant",
        content: [{ type: "text", text: item.text }],
        api: "openai-completions",
        provider: "openai-compatible",
        model: "history",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: now,
      });
    }
  }
  return out;
}

function getAllFileEntries(sessionManager: SessionManager): FileEntry[] {
  const header = sessionManager.getHeader();
  const entries = sessionManager.getEntries();
  return header ? [header, ...entries] : entries;
}

function extractToolResultText(result: unknown): string {
  const res = result as { content?: Array<{ type?: string; text?: string }> } | undefined;
  if (Array.isArray(res?.content)) {
    return res.content
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
  }
  if (typeof result === "string") return result;
  return JSON.stringify(result ?? "");
}

export interface PiSlashCommand {
  name: string;
  description: string;
  category: "prompt";
  argumentHint?: string;
}

/**
 * Lists the slash commands exposed by the built-in Pi engine:
 * only `compact` and native `skill:<name>` entries discovered via Pi's
 * own `DefaultResourceLoader` (so names stay in sync with `_expandSkillCommand`).
 */
export async function listPiCommands(cwd: string, dataDir: string): Promise<PiSlashCommand[]> {
  const commands: PiSlashCommand[] = [
    {
      name: "compact",
      description: "手动压缩当前会话上下文",
      category: "prompt",
      argumentHint: "[压缩说明]",
    },
  ];
  try {
    const agentDir = join(dataDir, "pi-agent");
    const settingsManager = SettingsManager.inMemory({});
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
      additionalSkillPaths: [join(dataDir, "skills")],
    });
    await resourceLoader.reload();
    const seen = new Set<string>(["compact"]);
    for (const skill of resourceLoader.getSkills().skills) {
      const name = `skill:${skill.name}`;
      if (seen.has(name)) continue;
      seen.add(name);
      commands.push({
        name,
        description: skill.description || "",
        category: "prompt",
      });
    }
  } catch {
    // Keep `compact` available even if skill directory loading fails.
  }
  return commands;
}

export class PiEngine {
  private readonly sessionStore?: SqlitePiSessionStore;

  constructor(private readonly options: PiEngineOptions) {
    if (options.appDb) {
      this.sessionStore = new SqlitePiSessionStore(options.appDb);
    }
  }

  async listCommands(cwd: string): Promise<PiSlashCommand[]> {
    return listPiCommands(cwd, this.options.dataDir);
  }

  /**
   * Append a user-executed `!` / `!!` bash result directly into the SQLite-backed
   * Pi SessionManager transcript without invoking the LLM.
   */
  recordBashExecution(
    sessionId: string,
    cwd: string,
    entry: {
      command: string;
      output: string;
      exitCode: number | null;
      cancelled: boolean;
      truncated: boolean;
      fullOutputPath?: string;
      fullOutputError?: string;
      excludeFromContext?: boolean;
      timestamp?: number;
    },
  ): void {
    if (!this.sessionStore) return;
    const savedEntries = this.sessionStore.loadEntries(sessionId);
    const sessionManager = SessionManager.inMemory(
      cwd,
      undefined,
      savedEntries.length > 0 ? savedEntries : undefined,
    );
    const initialEntryCount = getAllFileEntries(sessionManager).length;
    sessionManager.appendMessage({
      role: "bashExecution",
      command: entry.command,
      output: entry.output,
      exitCode: entry.exitCode ?? undefined,
      cancelled: entry.cancelled,
      truncated: entry.truncated,
      fullOutputPath: entry.fullOutputPath,
      ...(entry.fullOutputError !== undefined ? { fullOutputError: entry.fullOutputError } : {}),
      excludeFromContext: entry.excludeFromContext === true,
      timestamp: entry.timestamp ?? Date.now(),
    });
    const allEntries = getAllFileEntries(sessionManager);
    this.sessionStore.syncEntries(sessionId, allEntries, initialEntryCount);
  }

  private resolveChatModelAndStream(selector?: number | string): {
    model: Model<any>;
    streamFn: StreamFn;
    providerType: "openai-compatible" | "anthropic" | "google";
    modelDefaultLevel?: ModelThinkingLevel;
  } {
    if (this.options.customStreamFn) {
      const model: Model<any> = {
        id: typeof selector === "string" && selector ? selector : "test-model",
        name: typeof selector === "string" && selector ? selector : "test-model",
        api: "openai-completions",
        provider: "openai-compatible",
        baseUrl: "http://localhost",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8192,
      } as Model<any>;
      return { model, streamFn: this.options.customStreamFn, providerType: "openai-compatible" };
    }

    const cred = this.options.modelConfig.resolveModel(selector);
    if (!cred) {
      throw new Error("未配置可用模型，请先在「模型管理」中添加并启用模型服务");
    }

    const { providerType } = inferProviderProtocol(cred.baseUrl, cred.serviceName, cred.api);
    const model = buildPiModelFromSpec({
      id: cred.modelId,
      name: cred.modelName,
      provider: cred.serviceName,
      baseUrl: cred.baseUrl,
      api: cred.api,
      reasoning: cred.reasoning,
      supportsImage: cred.supportsImage,
      contextTokens: cred.contextTokens,
      outputTokens: cred.outputTokens,
      thinkingLevelMap: cred.thinkingLevelMap,
      compat: cred.compat,
    });

    // Preserve injected HTTP fetchers used in integration tests; otherwise use
    // pi-ai's native streamSimple so pi-chat matches pi-code's thinking semantics.
    const streamFn: StreamFn = this.options.fetcher
      ? createProviderStreamFn(
          {
            provider: {
              id: String(cred.serviceId),
              name: cred.serviceName,
              providerType,
              baseUrl: cred.baseUrl,
              models: [
                {
                  id: cred.modelId,
                  name: cred.modelName,
                  reasoning: cred.reasoning,
                  defaultThinkingLevel: cred.defaultThinkingLevel,
                  api: cred.api,
                  thinkingLevelMap: cred.thinkingLevelMap,
                  compat: cred.compat,
                  contextWindow: cred.contextTokens || 128_000,
                  maxTokens: cred.outputTokens || 8192,
                },
              ],
              isDefault: true,
              apiKeyMasked: cred.apiKey ? "****" : "",
              updatedAt: 0,
            },
            apiKey: cred.apiKey,
            modelId: cred.modelId,
          },
          this.options.fetcher,
        )
      : (m, context, options) =>
          streamSimple(m, context, {
            ...options,
            ...(cred.apiKey ? { apiKey: cred.apiKey } : {}),
          });

    return {
      model,
      streamFn,
      providerType,
      modelDefaultLevel: cred.defaultThinkingLevel,
    };
  }

  /**
   * Build native ToolDefinition[] for enabled platform/MCP tools so pi-coding-agent
   * invokes them directly in-process (zero MCP loopback overhead) while keeping
   * a single source of truth shared with the ACP MCP gateway.
   */
  private buildCustomTools(req: PiRunRequest): ToolDefinition[] {
    if (!this.options.mcp) return [];
    const filterOpts = req.mcpContext
      ? {
          allowedTags: this.options.mcp.resolveEffectiveTags(
            req.mcpContext.mcpTags,
            Boolean(req.mcpContext.isEmployeeChild),
          ),
          requireExplicitTags: Boolean(req.mcpContext.isEmployeeChild),
          excludeEmployeeTools: Boolean(req.mcpContext.isEmployeeChild),
        }
      : req.enabledMcpServers && req.enabledMcpServers.length > 0
        ? { allowedServerSlugs: req.enabledMcpServers, excludeEmployeeTools: true }
        : { excludeEmployeeTools: true };
    const enabled = this.options.mcp.getEnabledTools(filterOpts);

    return enabled.map((t) => ({
      name: t.exposedName,
      label: t.exposedName,
      description: t.description || `Platform/MCP tool (${t.serverSlug})`,
      promptSnippet: t.description ? t.description.split(/\r?\n/)[0]!.slice(0, 140) : `Tool from ${t.serverSlug}`,
      parameters: (t.inputSchema ?? { type: "object", properties: {} }) as ToolDefinition["parameters"],
      execute: async (_toolCallId, params) => {
        const res = await this.options.mcp!.callTool(
          t.exposedName,
          (params ?? {}) as Record<string, unknown>,
          req.mcpContext,
        );
        const text = typeof res === "string" ? res : JSON.stringify(res, null, 2);
        return {
          content: [{ type: "text", text }],
          details: res,
        };
      },
    }));
  }

  async runTurn(req: PiRunRequest): Promise<PiRunResult> {
    if (req.mode === "pi-code") {
      return this.runNativeCodeTurn(req);
    }
    return this.runChatTurn(req);
  }

  /**
   * Native @earendil-works/pi-coding-agent execution for `pi-code` mode:
   * - Native system prompt, default 4 coding tools (read, bash, edit, write),
   *   thinkingLevel (default medium, clamped to model), streamSimple, and auto-compaction.
   * - SQLite single-source-of-truth via `SessionManager.inMemory(..., entries)`.
   * - Platform & aggregated MCP tools injected via `customTools`.
   */
  private async runNativeCodeTurn(req: PiRunRequest): Promise<PiRunResult> {
    const cwd = req.cwd || process.cwd();
    const agentDir = join(this.options.dataDir, "pi-agent");

    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });

    let selectedModel: Model<any>;
    let overrideStreamFn: StreamFn | undefined;
    let modelDefaultLevel: ModelThinkingLevel | undefined;

    if (this.options.customStreamFn) {
      const id = typeof req.modelSelector === "string" && req.modelSelector ? req.modelSelector : "test-model";
      modelRuntime.registerProvider("openai-compatible", {
        baseUrl: "http://localhost",
        apiKey: "sk-mock",
        api: "openai-completions",
        models: [
          {
            id,
            name: id,
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 8192,
          },
        ],
      });
      await modelRuntime.setRuntimeApiKey("openai-compatible", "sk-mock");
      selectedModel = modelRuntime.getModel("openai-compatible", id) ?? ({
        id,
        name: id,
        api: "openai-completions",
        provider: "openai-compatible",
        baseUrl: "http://localhost",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8192,
      } as Model<any>);
      overrideStreamFn = this.options.customStreamFn;
    } else {
      const cred = this.options.modelConfig.resolveModel(req.modelSelector);
      if (!cred) {
        throw new Error("未配置可用模型，请先在「模型管理」中添加并启用模型服务");
      }

      const { providerType, api } = inferProviderProtocol(cred.baseUrl, cred.serviceName, cred.api);
      const providerId = cred.serviceName || `provider-${cred.serviceId}`;
      const contextWindow = cred.contextTokens || 128_000;
      const maxTokens = cred.outputTokens || 8192;
      modelDefaultLevel = cred.defaultThinkingLevel;
      const hasThinkingMap = Object.keys(cred.thinkingLevelMap).length > 0;
      const hasCompat = Object.keys(cred.compat).length > 0;

      modelRuntime.registerProvider(providerId, {
        baseUrl: cred.baseUrl,
        apiKey: cred.apiKey || "sk-placeholder",
        api,
        models: [
          {
            id: cred.modelId,
            name: cred.modelName,
            reasoning: cred.reasoning,
            input: cred.supportsImage ? ["text", "image"] : ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow,
            maxTokens,
            ...(hasThinkingMap ? { thinkingLevelMap: cred.thinkingLevelMap } : {}),
            ...(hasCompat ? { compat: cred.compat as any } : {}),
          },
        ],
      });
      await modelRuntime.setRuntimeApiKey(providerId, cred.apiKey || "sk-placeholder");

      const resolved = modelRuntime.getModel(providerId, cred.modelId);
      selectedModel =
        resolved ??
        buildPiModelFromSpec({
          id: cred.modelId,
          name: cred.modelName,
          provider: providerId,
          baseUrl: cred.baseUrl,
          api,
          reasoning: cred.reasoning,
          supportsImage: cred.supportsImage,
          contextTokens: contextWindow,
          outputTokens: maxTokens,
          thinkingLevelMap: cred.thinkingLevelMap,
          compat: cred.compat,
        });

      // Preserve injected HTTP fetchers used in integration tests
      if (this.options.fetcher) {
        overrideStreamFn = createProviderStreamFn(
          {
            provider: {
              id: String(cred.serviceId),
              name: providerId,
              providerType,
              baseUrl: cred.baseUrl,
              models: [
                {
                  id: cred.modelId,
                  name: cred.modelName,
                  reasoning: cred.reasoning,
                  defaultThinkingLevel: cred.defaultThinkingLevel,
                  api: cred.api,
                  thinkingLevelMap: cred.thinkingLevelMap,
                  compat: cred.compat,
                  contextWindow,
                  maxTokens,
                },
              ],
              isDefault: true,
              apiKeyMasked: cred.apiKey ? "****" : "",
              updatedAt: 0,
            },
            apiKey: cred.apiKey,
            modelId: cred.modelId,
          },
          this.options.fetcher,
        );
      }
    }

    const savedEntries = this.sessionStore ? this.sessionStore.loadEntries(req.sessionId) : [];
    const sessionManager = SessionManager.inMemory(
      cwd,
      undefined,
      savedEntries.length > 0 ? savedEntries : undefined,
    );
    const initialEntryCount = getAllFileEntries(sessionManager).length;

    const globalDefaultLevel = this.options.modelConfig.getModelDefaults().defaultThinkingLevel;
    const sessionEntryLevel = getLastRecordedThinkingLevel(savedEntries);
    const explicitFromSelector =
      typeof req.modelSelector === "string" && req.modelSelector.includes("#")
        ? normalizeThinkingLevel(req.modelSelector.slice(req.modelSelector.lastIndexOf("#") + 1))
        : undefined;
    const effectiveThinkingLevel = resolveEffectiveThinkingLevel({
      model: selectedModel,
      explicitLevel: req.thinkingLevel ?? explicitFromSelector,
      sessionEntryLevel,
      modelDefaultLevel,
      globalDefaultLevel,
    });

    const modelThinkingLevels: Record<string, ModelThinkingLevel> = {};
    if (modelDefaultLevel) {
      modelThinkingLevels[`${String(selectedModel.provider)}/${selectedModel.id}`] = modelDefaultLevel;
    }

    const settingsManager = SettingsManager.inMemory({
      defaultThinkingLevel: globalDefaultLevel,
      ...(Object.keys(modelThinkingLevels).length > 0 ? { modelThinkingLevels } : {}),
    });

    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
      additionalSkillPaths: [join(this.options.dataDir, "skills")],
      appendSystemPrompt: req.systemPrompt?.trim() ? [req.systemPrompt.trim()] : undefined,
    });
    await resourceLoader.reload();

    const customTools = this.buildCustomTools(req);

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: selectedModel,
      thinkingLevel: effectiveThinkingLevel,
      settingsManager,
      sessionManager,
      resourceLoader,
      customTools,
    });

    if (overrideStreamFn) {
      session.agent.streamFunction = overrideStreamFn;
    }

    const onAbort = () => {
      void session.abort();
    };
    req.signal.addEventListener("abort", onAbort, { once: true });

    const actualThinkingLevel = session.thinkingLevel as ModelThinkingLevel;
    const messageModel = {
      id: selectedModel.id,
      provider: String(selectedModel.provider),
      ...(selectedModel.reasoning ? { variant: actualThinkingLevel } : {}),
    };
    let fullText = "";
    let fullReasoning = "";
    let pendingThinking = "";
    let thinkingStartedAt = 0;
    let lastUsage: PiRunResult["usage"] | undefined;
    const tools = new ToolCallAggregator();

    const flushThinking = () => {
      if (!pendingThinking) return;
      const text = pendingThinking;
      const durationMs = thinkingStartedAt > 0 ? Math.max(0, Date.now() - thinkingStartedAt) : undefined;
      pendingThinking = "";
      thinkingStartedAt = 0;
      req.onEvent({ type: "thinking", text, final: true, durationMs });
    };

    const emitContextLifecycle = (usage?: PiRunResult["usage"], forceNullContext = false) => {
      try {
        const ctx = session.getContextUsage();
        const stats = session.getSessionStats();
        const contextUsed = forceNullContext ? null : ctx ? ctx.tokens : undefined;
        const contextLimit = ctx?.contextWindow ?? selectedModel.contextWindow;
        req.onEvent({
          type: "lifecycle",
          lifecycle: {
            state: "usage",
            ...(usage ? { usage } : {}),
            ...(typeof contextLimit === "number" && contextLimit > 0 ? { contextLimit } : {}),
            ...(contextUsed !== undefined ? { contextUsed } : {}),
            ...(stats
              ? {
                  sessionStats: {
                    input: stats.tokens.input,
                    output: stats.tokens.output,
                    cacheRead: stats.tokens.cacheRead,
                    cacheWrite: stats.tokens.cacheWrite,
                    total: stats.tokens.total,
                    ...(typeof stats.cost === "number" ? { cost: stats.cost } : {}),
                  },
                }
              : {}),
          },
        });
      } catch {
        // Best-effort telemetry: never break a turn if stats projection throws.
      }
    };

    const unsubscribe = session.subscribe((event) => {
      if (event.type === "message_update") {
        const sub = event.assistantMessageEvent;
        if (sub.type === "text_delta" && sub.delta) {
          flushThinking();
          fullText += sub.delta;
          req.onEvent({ type: "message", text: sub.delta, final: false, model: messageModel });
        } else if (sub.type === "thinking_delta" && sub.delta) {
          if (!thinkingStartedAt) thinkingStartedAt = Date.now();
          fullReasoning += sub.delta;
          pendingThinking += sub.delta;
          req.onEvent({ type: "thinking", text: sub.delta, final: false });
        } else if (sub.type === "thinking_end") {
          flushThinking();
        }
      } else if (event.type === "tool_execution_start") {
        flushThinking();
        const snapshot = tools.upsert({
          callId: event.toolCallId,
          name: event.toolName,
          input: event.args,
          status: "running",
        });
        req.onEvent({
          type: "tool_call",
          callId: snapshot.callId,
          name: snapshot.name,
          title: snapshot.title,
          kind: snapshot.kind,
          targets: snapshot.targets,
          input: snapshot.input,
          status: snapshot.status,
        });
      } else if (event.type === "tool_execution_end") {
        const rawRes = event.result as { details?: unknown } | undefined;
        const output = extractToolResultText(event.result);
        const prev = tools.upsert({
          callId: event.toolCallId,
          output,
          isError: Boolean(event.isError),
          status: event.isError ? "failed" : "completed",
        });
        const files = extractPiResultDiffs(rawRes?.details, prev.input);
        const snapshot =
          files.length > 0
            ? tools.upsert({ callId: event.toolCallId, files })
            : prev;
        tools.settle(event.toolCallId);
        req.onEvent({
          type: "tool_result",
          callId: snapshot.callId,
          name: snapshot.name,
          title: snapshot.title,
          kind: snapshot.kind,
          targets: snapshot.targets,
          input: snapshot.input,
          output: snapshot.output ?? "",
          isError: snapshot.isError,
          status: snapshot.status,
          metadata: snapshot.metadata,
        });
      } else if (event.type === "message_end") {
        const msg = event.message as AssistantMessage | undefined;
        if (msg && msg.role === "assistant" && msg.usage) {
          lastUsage = {
            input: msg.usage.input ?? 0,
            output: msg.usage.output ?? 0,
            cacheRead: msg.usage.cacheRead ?? 0,
            cacheWrite: msg.usage.cacheWrite ?? 0,
          };
          emitContextLifecycle(lastUsage);
        }
      }
    });

    try {
      const compactMatch = /^\/compact(?:\s+([\s\S]*))?$/.exec(req.prompt.trim());
      if (compactMatch) {
        const customInstructions = compactMatch[1]?.trim() || undefined;
        const result = await session.compact(customInstructions);
        const tokensBefore =
          typeof result?.tokensBefore === "number" ? result.tokensBefore : undefined;
        const summary = typeof result?.summary === "string" ? result.summary.trim() : "";
        const lines: string[] = [
          tokensBefore !== undefined
            ? `已压缩会话上下文（压缩前约 ${tokensBefore} tokens）。`
            : "已压缩会话上下文。",
        ];
        if (summary) {
          lines.push("", summary);
        }
        fullText = lines.join("\n");
        emitContextLifecycle(undefined, true);
        req.onEvent({ type: "message", text: fullText, final: true, model: messageModel });
        return {
          text: fullText,
          reasoning: "",
          thinkingLevel: selectedModel.reasoning ? actualThinkingLevel : undefined,
        };
      }
      const images = toEngineImageBlocks(req.images);
      await session.prompt(req.prompt, images.length > 0 ? { images } : undefined);
      flushThinking();
      emitContextLifecycle(lastUsage);
      req.onEvent({ type: "message", text: fullText, final: true, model: messageModel, usage: lastUsage });
      return {
        text: fullText,
        reasoning: fullReasoning,
        thinkingLevel: selectedModel.reasoning ? actualThinkingLevel : undefined,
        usage: lastUsage,
      };
    } finally {
      flushThinking();
      for (const pending of tools.flushPending(req.signal.aborted ? "cancelled" : "failed")) {
        req.onEvent({
          type: "tool_result",
          callId: pending.callId,
          name: pending.name,
          title: pending.title,
          kind: pending.kind,
          targets: pending.targets,
          input: pending.input,
          output: pending.output ?? "",
          isError: pending.isError,
          status: pending.status,
          metadata: pending.metadata,
        });
      }
      unsubscribe();
      req.signal.removeEventListener("abort", onAbort);
      if (this.sessionStore) {
        const allEntries = getAllFileEntries(sessionManager);
        this.sessionStore.syncEntries(req.sessionId, allEntries, initialEntryCount);
      }
      session.dispose();
    }
  }

  /** Lightweight chat mode (`pi-chat`) with optional MCP tools. */
  private async runChatTurn(req: PiRunRequest): Promise<PiRunResult> {
    const { model, streamFn, modelDefaultLevel } = this.resolveChatModelAndStream(req.modelSelector);
    const globalDefaultLevel = this.options.modelConfig.getModelDefaults().defaultThinkingLevel;
    const explicitFromSelector =
      typeof req.modelSelector === "string" && req.modelSelector.includes("#")
        ? normalizeThinkingLevel(req.modelSelector.slice(req.modelSelector.lastIndexOf("#") + 1))
        : undefined;
    const effectiveThinkingLevel = resolveEffectiveThinkingLevel({
      model,
      explicitLevel: req.thinkingLevel ?? explicitFromSelector,
      modelDefaultLevel,
      globalDefaultLevel,
    });

    const mcpTools: any[] = [];
    if (this.options.mcp && req.enableMcp) {
      const enabled = this.options.mcp.getEnabledTools(
        req.enabledMcpServers && req.enabledMcpServers.length > 0
          ? { allowedServerSlugs: req.enabledMcpServers, excludeEmployeeTools: true }
          : { excludeEmployeeTools: true },
      );
      for (const t of enabled) {
        mcpTools.push({
          name: t.exposedName,
          label: t.exposedName,
          description: t.description || `MCP tool (${t.serverSlug})`,
          parameters: t.inputSchema ?? { type: "object", properties: {} },
          execute: async (_toolCallId: string, params: Record<string, unknown>) => {
            const res = await this.options.mcp!.callTool(t.exposedName, params ?? {});
            const text = typeof res === "string" ? res : JSON.stringify(res, null, 2);
            return {
              content: [{ type: "text", text }],
              details: res,
            };
          },
        });
      }
    }

    const systemPrompt = req.systemPrompt?.trim() || "你是一个专业、简洁、乐于助人的 AI 助手。";

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        thinkingLevel: effectiveThinkingLevel,
        tools: mcpTools,
        messages: toAgentMessages(req.history),
      },
      streamFn,
    });

    const onAbort = () => agent.abort();
    req.signal.addEventListener("abort", onAbort, { once: true });

    const messageModel = {
      id: model.id,
      provider: String(model.provider),
      ...(model.reasoning ? { variant: effectiveThinkingLevel } : {}),
    };
    let fullText = "";
    let fullReasoning = "";
    let pendingThinking = "";
    let thinkingStartedAt = 0;
    let lastUsage: PiRunResult["usage"] | undefined;
    const chatTools = new ToolCallAggregator();

    const flushThinking = () => {
      if (!pendingThinking) return;
      const text = pendingThinking;
      const durationMs = thinkingStartedAt > 0 ? Math.max(0, Date.now() - thinkingStartedAt) : undefined;
      pendingThinking = "";
      thinkingStartedAt = 0;
      req.onEvent({ type: "thinking", text, final: true, durationMs });
    };

    const unsubscribe = agent.subscribe((event: AgentEvent) => {
      if (event.type === "message_update") {
        const sub = event.assistantMessageEvent;
        if (sub.type === "text_delta" && sub.delta) {
          flushThinking();
          fullText += sub.delta;
          req.onEvent({ type: "message", text: sub.delta, final: false, model: messageModel });
        } else if (sub.type === "thinking_delta" && sub.delta) {
          if (!thinkingStartedAt) thinkingStartedAt = Date.now();
          fullReasoning += sub.delta;
          pendingThinking += sub.delta;
          req.onEvent({ type: "thinking", text: sub.delta, final: false });
        } else if (sub.type === "thinking_end") {
          flushThinking();
        }
      } else if (event.type === "tool_execution_start") {
        flushThinking();
        const snapshot = chatTools.upsert({
          callId: event.toolCallId,
          name: event.toolName,
          input: event.args,
          status: "running",
        });
        req.onEvent({
          type: "tool_call",
          callId: snapshot.callId,
          name: snapshot.name,
          title: snapshot.title,
          kind: snapshot.kind,
          targets: snapshot.targets,
          input: snapshot.input,
          status: snapshot.status,
        });
      } else if (event.type === "tool_execution_end") {
        const rawRes = event.result as { details?: unknown } | undefined;
        const output = extractToolResultText(event.result);
        const prev = chatTools.upsert({
          callId: event.toolCallId,
          output,
          isError: Boolean(event.isError),
          status: event.isError ? "failed" : "completed",
        });
        const files = extractPiResultDiffs(rawRes?.details, prev.input);
        const snapshot =
          files.length > 0
            ? chatTools.upsert({ callId: event.toolCallId, files })
            : prev;
        chatTools.settle(event.toolCallId);
        req.onEvent({
          type: "tool_result",
          callId: snapshot.callId,
          name: snapshot.name,
          title: snapshot.title,
          kind: snapshot.kind,
          targets: snapshot.targets,
          input: snapshot.input,
          output: snapshot.output ?? "",
          isError: snapshot.isError,
          status: snapshot.status,
          metadata: snapshot.metadata,
        });
      } else if (event.type === "message_end") {
        const msg = event.message as AssistantMessage | undefined;
        if (msg && msg.role === "assistant" && msg.usage) {
          lastUsage = {
            input: msg.usage.input ?? 0,
            output: msg.usage.output ?? 0,
            cacheRead: msg.usage.cacheRead ?? 0,
            cacheWrite: msg.usage.cacheWrite ?? 0,
          };
        }
      }
    });

    try {
      const images = toEngineImageBlocks(req.images);
      await agent.prompt(req.prompt, images.length > 0 ? images : undefined);
      flushThinking();
      req.onEvent({ type: "message", text: fullText, final: true, model: messageModel, usage: lastUsage });
      return {
        text: fullText,
        reasoning: fullReasoning,
        thinkingLevel: model.reasoning ? effectiveThinkingLevel : undefined,
        usage: lastUsage,
      };
    } finally {
      flushThinking();
      unsubscribe();
      req.signal.removeEventListener("abort", onAbort);
    }
  }
}
