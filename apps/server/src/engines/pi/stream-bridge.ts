import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type JsonObject,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type SystemMessage,
  type TextContent,
  type ThinkingContent,
  type Tool,
  type ToolCall,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { ModelProviderPublic } from "@dev-platform/shared";

export interface ResolvedProviderConfig {
  provider: ModelProviderPublic;
  apiKey: string;
  modelId: string;
}

function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * Extracts the active system prompt, active tools (replaying toolsAdded / toolsRemoved
 * across SystemMessage entries via pi-ai's transcript helpers), and non-system messages.
 */
export function extractSystemAndTools(context: TranscriptContext): {
  systemPrompt: string;
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
  messages: Message[];
} {
  const systemPrompt = getCurrentSystemPrompt(context.messages);
  const activeTools = getCurrentTools(context.messages);
  const tools = activeTools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    parameters: (t.parameters ?? { type: "object", properties: {} }) as Record<string, unknown>,
  }));
  const messages = context.messages.filter((m) => m.role !== "system");

  return { systemPrompt, tools, messages };
}

function toOpenAiMessages(systemPrompt: string, messages: Message[]) {
  const out: Array<Record<string, unknown>> = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });

  for (const msg of messages) {
    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        out.push({ role: "user", content: msg.content });
      } else {
        const hasImage = msg.content.some((c) => c.type === "image");
        if (!hasImage) {
          const text = msg.content
            .map((c) => (c.type === "text" ? c.text : ""))
            .filter(Boolean)
            .join("\n");
          out.push({ role: "user", content: text });
        } else {
          const parts: Array<Record<string, unknown>> = [];
          for (const c of msg.content) {
            if (c.type === "text" && c.text) {
              parts.push({ type: "text", text: c.text });
            } else if (c.type === "image" && c.data) {
              const url = c.data.startsWith("data:")
                ? c.data
                : `data:${c.mimeType};base64,${c.data}`;
              parts.push({ type: "image_url", image_url: { url } });
            }
          }
          out.push({ role: "user", content: parts });
        }
      }
    } else if (msg.role === "assistant") {
      const textParts: string[] = [];
      const toolCalls: Array<Record<string, unknown>> = [];
      for (const part of msg.content) {
        if (part.type === "text") textParts.push(part.text);
        else if (part.type === "toolCall") {
          toolCalls.push({
            id: part.id,
            type: "function",
            function: { name: part.name, arguments: JSON.stringify(part.arguments ?? {}) },
          });
        }
      }
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: textParts.join("") || null,
      };
      if (toolCalls.length > 0) entry.tool_calls = toolCalls;
      out.push(entry);
    } else if (msg.role === "toolResult") {
      const text = msg.content
        .map((c) => (c.type === "text" ? c.text : ""))
        .filter(Boolean)
        .join("\n");
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: text,
      });
    }
  }
  return out;
}

async function* parseSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | undefined;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nlIdx).replace(/\r$/, "");
        buffer = buffer.slice(nlIdx + 1);
        if (!line) {
          currentEvent = undefined;
          continue;
        }
        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          yield { event: currentEvent, data: line.slice(5).trim() };
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function buildPiModel(resolved: ResolvedProviderConfig): Model<any> {
  const api =
    resolved.provider.providerType === "anthropic"
      ? "anthropic-messages"
      : resolved.provider.providerType === "google"
        ? "google-generative-ai"
        : "openai-completions";

  const entry = resolved.provider.models.find((m) => m.id === resolved.modelId);
  return {
    id: resolved.modelId,
    name: entry?.name ?? resolved.modelId,
    api,
    provider: resolved.provider.providerType,
    baseUrl: resolved.provider.baseUrl,
    reasoning: entry?.reasoning ?? false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry?.contextWindow ?? 128_000,
    maxTokens: entry?.maxTokens ?? 8192,
  } as Model<any>;
}

export interface LlmCompletionTool {
  type?: string;
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface LlmCompletionDelta {
  text?: string;
  reasoning?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

/**
 * High-level single-turn streaming completion built atop `createProviderStreamFn`.
 * Shared by orchestrator flows and non-agent LLM callers so OpenAI-compatible
 * and Anthropic protocols share one SSE bridge.
 */
export async function streamLlmCompletion(
  opts: {
    baseUrl: string;
    apiKey: string;
    modelId: string;
    providerType?: "openai-compatible" | "anthropic" | "google";
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    tools?: LlmCompletionTool[];
    signal?: AbortSignal;
    fetcher?: typeof fetch;
  },
  onDelta: (delta: LlmCompletionDelta) => void,
): Promise<void> {
  const providerType = opts.providerType ?? "openai-compatible";
  const resolved: ResolvedProviderConfig = {
    provider: {
      id: "flow",
      name: providerType,
      providerType,
      baseUrl: opts.baseUrl.replace(/\/+$/, ""),
      models: [{ id: opts.modelId, name: opts.modelId, reasoning: true, contextWindow: 128_000, maxTokens: 8192 }],
      isDefault: true,
      apiKeyMasked: opts.apiKey ? "****" : "",
      updatedAt: 0,
    },
    apiKey: opts.apiKey,
    modelId: opts.modelId,
  };

  const now = Date.now();
  const sysContent = opts.messages
    .filter((m) => m.role === "system" && m.content)
    .map((m) => m.content)
    .join("\n\n");

  const toolsAdded: Tool[] | undefined =
    opts.tools && opts.tools.length > 0
      ? opts.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description ?? "",
          parameters: (t.function.parameters ?? { type: "object", properties: {} }) as Tool["parameters"],
        }))
      : undefined;

  const transcript: Message[] = [];
  if (sysContent || toolsAdded) {
    const sysMsg: SystemMessage = {
      role: "system",
      content: sysContent,
      ...(toolsAdded ? { toolsAdded } : {}),
      timestamp: now,
    };
    transcript.push(sysMsg);
  }

  for (const m of opts.messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      transcript.push({ role: "user", content: m.content, timestamp: now });
    } else {
      transcript.push({
        role: "assistant",
        content: [{ type: "text", text: m.content }],
        api: providerType === "anthropic" ? "anthropic-messages" : "openai-completions",
        provider: providerType,
        model: opts.modelId,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: now,
      });
    }
  }

  const model = buildPiModel(resolved);
  const streamFn = createProviderStreamFn(resolved, opts.fetcher);
  const eventStream = await streamFn(model, { messages: transcript } as TranscriptContext, { signal: opts.signal });

  for await (const ev of eventStream) {
    if (ev.type === "thinking_delta" && ev.delta) {
      onDelta({ reasoning: ev.delta });
    } else if (ev.type === "text_delta" && ev.delta) {
      onDelta({ text: ev.delta });
    } else if (ev.type === "done") {
      const toolCalls = ev.message.content
        .filter((b: AssistantMessage["content"][number]): b is ToolCall => b.type === "toolCall")
        .map((tc: ToolCall) => ({
          id: tc.id,
          name: tc.name,
          arguments: JSON.stringify(tc.arguments ?? {}),
        }));
      if (toolCalls.length > 0) {
        onDelta({ toolCalls });
      }
    } else if (ev.type === "error") {
      throw new Error(ev.error.errorMessage || "LLM stream failed");
    }
  }
}

/**
 * Bridges ConfigService ModelProvider (OpenAI / OpenAI-compatible / Anthropic / Google)
 * to pi-agent-core's StreamFn contract using native fetch SSE streaming.
 */
export function createProviderStreamFn(
  resolved: ResolvedProviderConfig,
  fetcher: typeof fetch = fetch
): StreamFn {
  return (model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => {
    const stream = createAssistantMessageEventStream();

    void (async () => {
      const partial: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };

      try {
        stream.push({ type: "start", partial });
        const { systemPrompt, tools, messages } = extractSystemAndTools(context);

        if (resolved.provider.providerType === "anthropic") {
          await streamAnthropic(resolved, fetcher, partial, stream, systemPrompt, tools, messages, options?.signal);
        } else {
          await streamOpenAiCompatible(resolved, fetcher, partial, stream, systemPrompt, tools, messages, options?.signal);
        }

        const hasToolCall = partial.content.some((b) => b.type === "toolCall");
        partial.stopReason = options?.signal?.aborted ? "aborted" : hasToolCall ? "toolUse" : "stop";
        stream.push({ type: "done", reason: partial.stopReason === "toolUse" ? "toolUse" : "stop", message: partial });
        stream.end(partial);
      } catch (err) {
        const isAbort = options?.signal?.aborted || (err instanceof Error && err.name === "AbortError");
        partial.stopReason = isAbort ? "aborted" : "error";
        partial.errorMessage = err instanceof Error ? err.message : String(err);
        stream.push({ type: "error", reason: isAbort ? "aborted" : "error", error: partial });
        stream.end(partial);
      }
    })();

    return stream;
  };
}

async function streamOpenAiCompatible(
  resolved: ResolvedProviderConfig,
  fetcher: typeof fetch,
  partial: AssistantMessage,
  stream: AssistantMessageEventStream,
  systemPrompt: string,
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
  messages: Message[],
  signal?: AbortSignal
) {
  const body: Record<string, unknown> = {
    model: resolved.modelId,
    messages: toOpenAiMessages(systemPrompt, messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (resolved.apiKey) {
    headers.authorization = `Bearer ${resolved.apiKey}`;
  }

  const res = await fetcher(`${resolved.provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Provider HTTP ${res.status}: ${errText || res.statusText}`);
  }

  let textBlockIdx = -1;
  let thinkingBlockIdx = -1;
  const toolSlots = new Map<number, { contentIdx: number; argsBuf: string }>();

  for await (const { data } of parseSseLines(res.body)) {
    if (!data || data === "[DONE]") break;
    let parsed: any;
    try {
      parsed = JSON.parse(data);
    } catch {
      continue;
    }

    if (parsed.usage) {
      partial.usage.input = parsed.usage.prompt_tokens ?? partial.usage.input;
      partial.usage.output = parsed.usage.completion_tokens ?? partial.usage.output;
      partial.usage.totalTokens = parsed.usage.total_tokens ?? partial.usage.input + partial.usage.output;
    }

    const delta = parsed.choices?.[0]?.delta;
    if (!delta) continue;

    if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
      if (thinkingBlockIdx === -1) {
        const block: ThinkingContent = { type: "thinking", thinking: "" };
        thinkingBlockIdx = partial.content.push(block) - 1;
        stream.push({ type: "thinking_start", contentIndex: thinkingBlockIdx, partial });
      }
      (partial.content[thinkingBlockIdx] as ThinkingContent).thinking += delta.reasoning_content;
      stream.push({
        type: "thinking_delta",
        contentIndex: thinkingBlockIdx,
        delta: delta.reasoning_content,
        partial,
      });
    }

    if (typeof delta.content === "string" && delta.content) {
      if (textBlockIdx === -1) {
        const block: TextContent = { type: "text", text: "" };
        textBlockIdx = partial.content.push(block) - 1;
        stream.push({ type: "text_start", contentIndex: textBlockIdx, partial });
      }
      (partial.content[textBlockIdx] as TextContent).text += delta.content;
      stream.push({
        type: "text_delta",
        contentIndex: textBlockIdx,
        delta: delta.content,
        partial,
      });
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const slotIdx = typeof tc.index === "number" ? tc.index : 0;
        let slot = toolSlots.get(slotIdx);
        if (!slot) {
          const toolBlock: ToolCall = {
            type: "toolCall",
            id: tc.id || crypto.randomUUID(),
            name: tc.function?.name || "",
            arguments: {},
          };
          const contentIdx = partial.content.push(toolBlock) - 1;
          slot = { contentIdx, argsBuf: "" };
          toolSlots.set(slotIdx, slot);
          stream.push({ type: "toolcall_start", contentIndex: contentIdx, partial });
        }
        const block = partial.content[slot.contentIdx] as ToolCall;
        if (tc.id) block.id = tc.id;
        if (tc.function?.name) block.name = tc.function.name;
        if (typeof tc.function?.arguments === "string") {
          slot.argsBuf += tc.function.arguments;
          stream.push({
            type: "toolcall_delta",
            contentIndex: slot.contentIdx,
            delta: tc.function.arguments,
            partial,
          });
        }
      }
    }
  }

  if (thinkingBlockIdx !== -1) {
    stream.push({
      type: "thinking_end",
      contentIndex: thinkingBlockIdx,
      content: (partial.content[thinkingBlockIdx] as ThinkingContent).thinking,
      partial,
    });
  }
  if (textBlockIdx !== -1) {
    stream.push({
      type: "text_end",
      contentIndex: textBlockIdx,
      content: (partial.content[textBlockIdx] as TextContent).text,
      partial,
    });
  }
  for (const slot of toolSlots.values()) {
    const block = partial.content[slot.contentIdx] as ToolCall;
    try {
      block.arguments = slot.argsBuf ? (JSON.parse(slot.argsBuf) as JsonObject) : {};
    } catch {
      block.arguments = { _raw: slot.argsBuf };
    }
    stream.push({ type: "toolcall_end", contentIndex: slot.contentIdx, toolCall: block, partial });
  }
}

async function streamAnthropic(
  resolved: ResolvedProviderConfig,
  fetcher: typeof fetch,
  partial: AssistantMessage,
  stream: AssistantMessageEventStream,
  systemPrompt: string,
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
  messages: Message[],
  signal?: AbortSignal
) {
  const anthMessages: Array<{ role: string; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === "user") {
      anthMessages.push({
        role: "user",
        content:
          typeof m.content === "string"
            ? m.content
            : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"),
      });
    } else if (m.role === "toolResult") {
      anthMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: m.toolCallId,
            content: m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"),
            is_error: m.isError,
          },
        ],
      });
    } else if (m.role === "assistant") {
      anthMessages.push({
        role: "assistant",
        content: m.content.map((c) => {
          if (c.type === "text") return { type: "text", text: c.text };
          if (c.type === "toolCall") return { type: "tool_use", id: c.id, name: c.name, input: c.arguments };
          return { type: "text", text: "" };
        }),
      });
    }
  }

  const body: Record<string, unknown> = {
    model: resolved.modelId,
    max_tokens: 4096,
    stream: true,
    messages: anthMessages,
  };
  if (systemPrompt) body.system = systemPrompt;
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }

  const res = await fetcher(`${resolved.provider.baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": resolved.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Anthropic HTTP ${res.status}: ${errText || res.statusText}`);
  }

  const blockMap = new Map<number, { contentIdx: number; kind: "text" | "thinking" | "tool"; argsBuf: string }>();

  for await (const { data } of parseSseLines(res.body)) {
    if (!data) continue;
    let evt: any;
    try {
      evt = JSON.parse(data);
    } catch {
      continue;
    }

    if (evt.type === "message_start" && evt.message?.usage) {
      partial.usage.input = evt.message.usage.input_tokens ?? 0;
    } else if (evt.type === "message_delta" && evt.usage) {
      partial.usage.output = evt.usage.output_tokens ?? partial.usage.output;
      partial.usage.totalTokens = partial.usage.input + partial.usage.output;
    } else if (evt.type === "content_block_start") {
      const idx = evt.index as number;
      if (evt.content_block?.type === "text") {
        const contentIdx = partial.content.push({ type: "text", text: "" }) - 1;
        blockMap.set(idx, { contentIdx, kind: "text", argsBuf: "" });
        stream.push({ type: "text_start", contentIndex: contentIdx, partial });
      } else if (evt.content_block?.type === "thinking") {
        const contentIdx = partial.content.push({ type: "thinking", thinking: "" }) - 1;
        blockMap.set(idx, { contentIdx, kind: "thinking", argsBuf: "" });
        stream.push({ type: "thinking_start", contentIndex: contentIdx, partial });
      } else if (evt.content_block?.type === "tool_use") {
        const contentIdx =
          partial.content.push({
            type: "toolCall",
            id: evt.content_block.id,
            name: evt.content_block.name,
            arguments: {},
          }) - 1;
        blockMap.set(idx, { contentIdx, kind: "tool", argsBuf: "" });
        stream.push({ type: "toolcall_start", contentIndex: contentIdx, partial });
      }
    } else if (evt.type === "content_block_delta") {
      const slot = blockMap.get(evt.index);
      if (!slot) continue;
      if (evt.delta?.type === "text_delta") {
        (partial.content[slot.contentIdx] as TextContent).text += evt.delta.text;
        stream.push({ type: "text_delta", contentIndex: slot.contentIdx, delta: evt.delta.text, partial });
      } else if (evt.delta?.type === "thinking_delta") {
        (partial.content[slot.contentIdx] as ThinkingContent).thinking += evt.delta.thinking;
        stream.push({ type: "thinking_delta", contentIndex: slot.contentIdx, delta: evt.delta.thinking, partial });
      } else if (evt.delta?.type === "input_json_delta") {
        slot.argsBuf += evt.delta.partial_json;
        stream.push({ type: "toolcall_delta", contentIndex: slot.contentIdx, delta: evt.delta.partial_json, partial });
      }
    } else if (evt.type === "content_block_stop") {
      const slot = blockMap.get(evt.index);
      if (!slot) continue;
      if (slot.kind === "text") {
        stream.push({
          type: "text_end",
          contentIndex: slot.contentIdx,
          content: (partial.content[slot.contentIdx] as TextContent).text,
          partial,
        });
      } else if (slot.kind === "thinking") {
        stream.push({
          type: "thinking_end",
          contentIndex: slot.contentIdx,
          content: (partial.content[slot.contentIdx] as ThinkingContent).thinking,
          partial,
        });
      } else if (slot.kind === "tool") {
        const block = partial.content[slot.contentIdx] as ToolCall;
        try {
          block.arguments = slot.argsBuf ? (JSON.parse(slot.argsBuf) as JsonObject) : {};
        } catch {
          block.arguments = { _raw: slot.argsBuf };
        }
        stream.push({ type: "toolcall_end", contentIndex: slot.contentIdx, toolCall: block, partial });
      }
    }
  }
}
