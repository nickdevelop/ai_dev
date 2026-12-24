import {
  MODEL_APIS,
  MODEL_THINKING_LEVELS,
  THINKING_FORMATS,
  type ModelApi,
  type ModelCompat,
  type ModelThinkingLevel,
  type ThinkingFormat,
  type ThinkingLevelMap,
} from "@dev-platform/shared";
import type { Model } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import type { FileEntry } from "@earendil-works/pi-coding-agent";

export const DEFAULT_GLOBAL_THINKING_LEVEL: ModelThinkingLevel = "medium";

const VALID_THINKING_LEVELS = new Set<string>(MODEL_THINKING_LEVELS);
const VALID_APIS = new Set<string>(MODEL_APIS);
const VALID_THINKING_FORMATS = new Set<string>(THINKING_FORMATS);

export function normalizeThinkingLevel(raw?: string | null): ModelThinkingLevel | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !VALID_THINKING_LEVELS.has(trimmed)) return undefined;
  return trimmed as ModelThinkingLevel;
}

export function normalizeModelApi(raw?: string | null): ModelApi | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !VALID_APIS.has(trimmed)) return undefined;
  return trimmed as ModelApi;
}

export function parseThinkingLevelMap(raw?: string | ThinkingLevelMap | null): ThinkingLevelMap {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const record = obj as Record<string, unknown>;
  const out: ThinkingLevelMap = {};
  for (const level of MODEL_THINKING_LEVELS) {
    const val = record[level];
    if (val === null) {
      out[level] = null;
    } else if (typeof val === "string" && val.trim().length > 0) {
      out[level] = val.trim();
    }
  }
  return out;
}

export function parseModelCompat(raw?: string | ModelCompat | null): ModelCompat {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const record = obj as Record<string, unknown>;
  const out: ModelCompat = {};
  if (typeof record.thinkingFormat === "string" && VALID_THINKING_FORMATS.has(record.thinkingFormat)) {
    out.thinkingFormat = record.thinkingFormat as ThinkingFormat;
  }
  if (typeof record.supportsReasoningEffort === "boolean") {
    out.supportsReasoningEffort = record.supportsReasoningEffort;
  }
  if (record.maxTokensField === "max_tokens" || record.maxTokensField === "max_completion_tokens") {
    out.maxTokensField = record.maxTokensField;
  }
  return out;
}

export function inferProviderProtocol(
  baseUrl: string,
  serviceName: string,
  explicitApi?: ModelApi | string,
): {
  providerType: "openai-compatible" | "anthropic" | "google";
  api: ModelApi;
} {
  const normalizedApi = normalizeModelApi(explicitApi);
  if (normalizedApi) {
    if (normalizedApi === "anthropic-messages") {
      return { providerType: "anthropic", api: normalizedApi };
    }
    if (normalizedApi === "google-generative-ai") {
      return { providerType: "google", api: normalizedApi };
    }
    return { providerType: "openai-compatible", api: normalizedApi };
  }

  const lowerUrl = baseUrl.toLowerCase();
  const lowerName = serviceName.toLowerCase();
  if (
    lowerUrl.includes("api.anthropic.com") ||
    lowerUrl.includes("/anthropic") ||
    lowerName.includes("anthropic")
  ) {
    return { providerType: "anthropic", api: "anthropic-messages" };
  }
  if (lowerUrl.includes("generativelanguage.googleapis.com") || lowerName.includes("gemini")) {
    return { providerType: "google", api: "google-generative-ai" };
  }
  return { providerType: "openai-compatible", api: "openai-completions" };
}

export interface PiModelSpec {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  api?: ModelApi | string;
  reasoning?: boolean;
  supportsImage?: boolean;
  contextTokens?: number;
  outputTokens?: number;
  thinkingLevelMap?: ThinkingLevelMap;
  compat?: ModelCompat;
}

export function buildPiModelFromSpec(spec: PiModelSpec): Model<any> {
  const { api } = inferProviderProtocol(spec.baseUrl, spec.provider, spec.api);
  const thinkingLevelMap = spec.thinkingLevelMap && Object.keys(spec.thinkingLevelMap).length > 0
    ? spec.thinkingLevelMap
    : undefined;
  const compat = spec.compat && Object.keys(spec.compat).length > 0
    ? spec.compat
    : undefined;

  return {
    id: spec.id,
    name: spec.name || spec.id,
    api,
    provider: spec.provider,
    baseUrl: spec.baseUrl,
    reasoning: Boolean(spec.reasoning),
    input: spec.supportsImage ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: spec.contextTokens || 128_000,
    maxTokens: spec.outputTokens || 8192,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(compat ? { compat } : {}),
  } as Model<any>;
}

/**
 * Returns selectable thinking levels for UI display.
 * When a model does not support reasoning, returns [] so the thinking control hides.
 */
export function getSelectableThinkingLevels(model: Model<any>): ModelThinkingLevel[] {
  if (!model.reasoning) return [];
  return getSupportedThinkingLevels(model) as ModelThinkingLevel[];
}

export function getLastRecordedThinkingLevel(entries: FileEntry[]): ModelThinkingLevel | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: string; thinkingLevel?: string } | undefined;
    if (entry?.type === "thinking_level_change") {
      return normalizeThinkingLevel(entry.thinkingLevel);
    }
  }
  return undefined;
}

/**
 * Resolves the effective thinking level using pi-coding-agent's exact 4-layer priority:
 * 1. Explicit / session thinkingLevel
 * 2. Recorded thinking_level_change in existing session transcript (pi-code resume)
 * 3. Per-model default thinking level
 * 4. Global default thinking level (fallback: "medium")
 * Finally clamped to the model's supported thinking levels.
 */
export function resolveEffectiveThinkingLevel(opts: {
  model: Model<any>;
  explicitLevel?: string | null;
  sessionEntryLevel?: string | null;
  modelDefaultLevel?: string | null;
  globalDefaultLevel?: string | null;
}): ModelThinkingLevel {
  const candidate =
    normalizeThinkingLevel(opts.explicitLevel) ??
    normalizeThinkingLevel(opts.sessionEntryLevel) ??
    normalizeThinkingLevel(opts.modelDefaultLevel) ??
    normalizeThinkingLevel(opts.globalDefaultLevel) ??
    DEFAULT_GLOBAL_THINKING_LEVEL;

  return clampThinkingLevel(opts.model, candidate) as ModelThinkingLevel;
}
