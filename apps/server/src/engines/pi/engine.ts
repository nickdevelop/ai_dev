import { Agent, type AgentEvent, type AgentMessage, type StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, Model } from "@earendil-works/pi-ai";
import type { BlobStore } from "../../db/blobs.ts";
import type { McpService } from "../../modules/mcp/service.ts";
import type { ModelConfigService } from "../../modules/models/service.ts";
import type { InteractionCoordinator } from "../acp/elicitation.ts";
import { discoverSkills, loadAgentsInstructions } from "./skills.ts";
import { createProviderStreamFn } from "./stream-bridge.ts";
import { buildPiSystemPrompt } from "./system-prompt.ts";
import { createCodingTools } from "./tools.ts";

export interface PiHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface PiTurnEvent {
  type: "thinking" | "message" | "tool_call" | "tool_result" | "interaction" | "error";
  text?: string;
  final?: boolean;
  durationMs?: number;
  callId?: string;
  name?: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  model?: { id: string; provider: string; variant?: string };
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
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
  modelSelector?: number | string;
  systemPrompt?: string;
  enableMcp?: boolean;
  enabledMcpServers?: string[];
  history: PiHistoryMessage[];
  signal: AbortSignal;
  interactions?: InteractionCoordinator;
  onEvent: (ev: PiTurnEvent) => void;
}

export interface PiRunResult {
  text: string;
  reasoning: string;
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

export interface PiEngineOptions {
  dataDir: string;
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

export class PiEngine {
  constructor(private readonly options: PiEngineOptions) {}

  private resolveModelAndStream(selector?: number | string): {
    model: Model<any>;
    streamFn: StreamFn;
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
      return { model, streamFn: this.options.customStreamFn };
    }

    const cred = this.options.modelConfig.resolveModel(selector);
    if (!cred) {
      throw new Error("未配置可用模型，请先在「模型管理」中添加并启用模型服务");
    }

    const model: Model<any> = {
      id: cred.modelId,
      name: cred.modelName,
      api: "openai-completions",
      provider: cred.serviceName,
      baseUrl: cred.baseUrl,
      reasoning: true,
      input: cred.supportsImage ? ["text", "image"] : ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: cred.contextTokens || 128_000,
      maxTokens: cred.outputTokens || 8192,
    } as Model<any>;

    const streamFn = createProviderStreamFn(
      {
        provider: {
          id: String(cred.serviceId),
          name: cred.serviceName,
          providerType: "openai-compatible",
          baseUrl: cred.baseUrl,
          models: [{ id: cred.modelId, name: cred.modelName, reasoning: true, contextWindow: cred.contextTokens || 128000, maxTokens: cred.outputTokens || 8192 }],
          isDefault: true,
          apiKeyMasked: cred.apiKey ? "****" : "",
          updatedAt: 0,
        },
        apiKey: cred.apiKey,
        modelId: cred.modelId,
      },
      this.options.fetcher,
    );

    return { model, streamFn };
  }

  async runTurn(req: PiRunRequest): Promise<PiRunResult> {
    const { model, streamFn } = this.resolveModelAndStream(req.modelSelector);
    const isCodeMode = req.mode === "pi-code";

    const baseTools = isCodeMode && req.cwd ? createCodingTools({ projectRoot: req.cwd }) : [];
    const mcpTools: any[] = [];
    if (this.options.mcp && (isCodeMode || req.enableMcp)) {
      const enabled = this.options.mcp.getEnabledTools(
        req.enabledMcpServers && req.enabledMcpServers.length > 0
          ? { allowedServerSlugs: req.enabledMcpServers }
          : undefined,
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
    const tools = [...baseTools, ...mcpTools];

    let systemPrompt: string;
    if (isCodeMode) {
      const agentsMd = req.cwd ? loadAgentsInstructions(req.cwd, this.options.dataDir) : { layers: [] };
      const skills = req.cwd ? discoverSkills(req.cwd, this.options.dataDir, this.options.homeDir) : [];
      systemPrompt = buildPiSystemPrompt({
        tools,
        cwd: req.cwd,
        model: { id: model.id, name: model.name, provider: String(model.provider) },
        contextFiles: agentsMd.layers,
        skills,
        appendSystemPrompt: req.systemPrompt,
      });
    } else {
      systemPrompt = req.systemPrompt?.trim() || "你是一个专业、简洁、乐于助人的 AI 助手。";
    }

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        thinkingLevel: "off",
        tools,
        messages: toAgentMessages(req.history),
      },
      streamFn,
    });

    const onAbort = () => agent.abort();
    req.signal.addEventListener("abort", onAbort, { once: true });

    const messageModel = { id: model.id, provider: String(model.provider) };
    let fullText = "";
    let fullReasoning = "";
    let pendingThinking = "";
    let thinkingStartedAt = 0;
    let lastUsage: PiRunResult["usage"] | undefined;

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
        req.onEvent({
          type: "tool_call",
          callId: event.toolCallId,
          name: event.toolName,
          input: event.args,
        });
      } else if (event.type === "tool_execution_end") {
        const res = event.result as { content?: Array<{ type?: string; text?: string }> } | undefined;
        const output = Array.isArray(res?.content)
          ? res.content
              .filter((c) => c.type === "text" && typeof c.text === "string")
              .map((c) => c.text)
              .join("\n")
          : typeof event.result === "string"
            ? event.result
            : JSON.stringify(event.result ?? "");
        req.onEvent({
          type: "tool_result",
          callId: event.toolCallId,
          output,
          isError: Boolean(event.isError),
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
      await agent.prompt(req.prompt);
      flushThinking();
      req.onEvent({ type: "message", text: fullText, final: true, model: messageModel, usage: lastUsage });
      return { text: fullText, reasoning: fullReasoning, usage: lastUsage };
    } finally {
      flushThinking();
      unsubscribe();
      req.signal.removeEventListener("abort", onAbort);
    }
  }
}
