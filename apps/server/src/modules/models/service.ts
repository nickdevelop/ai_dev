import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ModelApi, ModelCompat, ModelThinkingLevel, ThinkingLevelMap } from "@dev-platform/shared";
import { getAppConfig, modelServices, models, setAppConfig, type AppDb } from "../../db/index.ts";
import type { SecretCipher } from "../../infra/crypto.ts";
import {
  DEFAULT_GLOBAL_THINKING_LEVEL,
  normalizeModelApi,
  normalizeThinkingLevel,
  parseModelCompat,
  parseThinkingLevelMap,
} from "../../engines/pi/model-config.ts";

export type ModelType = "llm" | "embedding";

export interface ModelDefaultsDto {
  defaultThinkingLevel: ModelThinkingLevel;
}

export interface ModelDto {
  id: number;
  serviceId: number;
  modelId: string;
  name: string;
  modelType: ModelType;
  supportsText: boolean;
  supportsImage: boolean;
  supportsTools: boolean;
  reasoning: boolean;
  defaultThinkingLevel?: ModelThinkingLevel;
  api?: ModelApi;
  thinkingLevelMap?: ThinkingLevelMap;
  compat?: ModelCompat;
  contextTokens: number;
  outputTokens: number;
  dimensions: number;
  enabled: boolean;
  usable: boolean;
}

export interface ServiceDto {
  id: number;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  secretRef: string;
  enabled: boolean;
  models: ModelDto[];
}

export interface ServiceInput {
  name: string;
  baseUrl: string;
  apiKey?: string;
  enabled?: boolean;
}

export interface ModelInput {
  modelId: string;
  name: string;
  modelType?: ModelType;
  supportsText?: boolean;
  supportsImage?: boolean;
  supportsTools?: boolean;
  reasoning?: boolean;
  defaultThinkingLevel?: ModelThinkingLevel | "";
  api?: ModelApi | "";
  thinkingLevelMap?: ThinkingLevelMap;
  compat?: ModelCompat;
  contextTokens?: number;
  outputTokens?: number;
  dimensions?: number;
  enabled?: boolean;
}

export interface ResolvedModelCredential {
  numericId: number;
  serviceId: number;
  serviceName: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  modelName: string;
  contextTokens: number;
  outputTokens: number;
  supportsTools: boolean;
  supportsImage: boolean;
  reasoning: boolean;
  defaultThinkingLevel?: ModelThinkingLevel;
  api?: ModelApi;
  thinkingLevelMap: ThinkingLevelMap;
  compat: ModelCompat;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export class ModelConfigService {
  constructor(
    private appDb: AppDb,
    private cipher: SecretCipher,
  ) {}

  listServices(): ServiceDto[] {
    const svcRows = this.appDb.db.select().from(modelServices).all();
    const modelRows = this.appDb.db.select().from(models).all();
    const byService = new Map<number, ModelDto[]>();

    for (const s of svcRows) {
      byService.set(s.id, []);
    }

    for (const m of modelRows) {
      const parent = svcRows.find((s) => s.id === m.serviceId);
      const list = byService.get(m.serviceId) ?? [];
      list.push(this.toModelDto(m, parent?.enabled ?? false));
      byService.set(m.serviceId, list);
    }

    return svcRows.map((s) => ({
      id: s.id,
      name: s.name,
      baseUrl: s.baseUrl,
      hasKey: Boolean(s.apiKeyEnc),
      secretRef: s.secretRef,
      enabled: s.enabled,
      models: byService.get(s.id) ?? [],
    }));
  }

  getServiceById(id: number): ServiceDto | null {
    const s = this.appDb.db.select().from(modelServices).where(eq(modelServices.id, id)).get();
    if (!s) return null;
    const mRows = this.appDb.db.select().from(models).where(eq(models.serviceId, id)).all();
    return {
      id: s.id,
      name: s.name,
      baseUrl: s.baseUrl,
      hasKey: Boolean(s.apiKeyEnc),
      secretRef: s.secretRef,
      enabled: s.enabled,
      models: mRows.map((m) => this.toModelDto(m, s.enabled)),
    };
  }

  createService(input: ServiceInput): ServiceDto {
    const now = new Date().toISOString();
    const apiKeyEnc = input.apiKey?.trim() ? this.cipher.encrypt(input.apiKey.trim()) : "";
    const secretRef = apiKeyEnc ? `svc_${randomBytes(8).toString("hex")}` : "";
    const inserted = this.appDb.db
      .insert(modelServices)
      .values({
        name: input.name.trim(),
        baseUrl: normalizeBaseUrl(input.baseUrl),
        apiKeyEnc,
        secretRef,
        enabled: input.enabled ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return {
      id: inserted.id,
      name: inserted.name,
      baseUrl: inserted.baseUrl,
      hasKey: Boolean(inserted.apiKeyEnc),
      secretRef: inserted.secretRef,
      enabled: inserted.enabled,
      models: [],
    };
  }

  updateService(id: number, input: ServiceInput): ServiceDto | null {
    const existing = this.appDb.db.select().from(modelServices).where(eq(modelServices.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const hasNewKey = typeof input.apiKey === "string" && input.apiKey.trim().length > 0;
    const apiKeyEnc = hasNewKey ? this.cipher.encrypt(input.apiKey!.trim()) : existing.apiKeyEnc;
    const secretRef = hasNewKey
      ? `svc_${randomBytes(8).toString("hex")}`
      : existing.secretRef;

    this.appDb.db
      .update(modelServices)
      .set({
        name: input.name?.trim() || existing.name,
        baseUrl: input.baseUrl ? normalizeBaseUrl(input.baseUrl) : existing.baseUrl,
        apiKeyEnc,
        secretRef,
        enabled: input.enabled ?? existing.enabled,
        updatedAt: now,
      })
      .where(eq(modelServices.id, id))
      .run();

    return this.getServiceById(id);
  }

  deleteService(id: number): boolean {
    const res = this.appDb.db.delete(modelServices).where(eq(modelServices.id, id)).returning().all();
    return res.length > 0;
  }

  getModelDefaults(): ModelDefaultsDto {
    const stored = getAppConfig<{ defaultThinkingLevel?: string }>(
      this.appDb,
      "settings.model_defaults",
      { defaultThinkingLevel: DEFAULT_GLOBAL_THINKING_LEVEL },
    );
    return {
      defaultThinkingLevel:
        normalizeThinkingLevel(stored?.defaultThinkingLevel) ?? DEFAULT_GLOBAL_THINKING_LEVEL,
    };
  }

  setModelDefaults(input: { defaultThinkingLevel?: string }): ModelDefaultsDto {
    const next: ModelDefaultsDto = {
      defaultThinkingLevel:
        normalizeThinkingLevel(input.defaultThinkingLevel) ?? DEFAULT_GLOBAL_THINKING_LEVEL,
    };
    setAppConfig(this.appDb, "settings.model_defaults", next);
    return next;
  }

  addModel(serviceId: number, input: ModelInput): ModelDto | null {
    const svc = this.appDb.db.select().from(modelServices).where(eq(modelServices.id, serviceId)).get();
    if (!svc) return null;
    const now = new Date().toISOString();
    const defaultThinkingLevel =
      input.defaultThinkingLevel ? (normalizeThinkingLevel(input.defaultThinkingLevel) ?? "") : "";
    const api = input.api ? (normalizeModelApi(input.api) ?? "") : "";
    const thinkingLevelMap = parseThinkingLevelMap(input.thinkingLevelMap);
    const compat = parseModelCompat(input.compat);
    const inserted = this.appDb.db
      .insert(models)
      .values({
        serviceId,
        modelId: input.modelId.trim(),
        name: (input.name || input.modelId).trim(),
        modelType: input.modelType ?? "llm",
        supportsText: input.supportsText ?? true,
        supportsImage: input.supportsImage ?? false,
        supportsTools: input.supportsTools ?? true,
        reasoning: input.reasoning ?? false,
        defaultThinkingLevel,
        api,
        thinkingLevelMapJson: JSON.stringify(thinkingLevelMap),
        compatJson: JSON.stringify(compat),
        contextTokens: input.contextTokens ?? 128000,
        outputTokens: input.outputTokens ?? 8192,
        dimensions: input.dimensions ?? 0,
        enabled: input.enabled ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toModelDto(inserted, svc.enabled);
  }

  updateModel(id: number, input: ModelInput): ModelDto | null {
    const existing = this.appDb.db.select().from(models).where(eq(models.id, id)).get();
    if (!existing) return null;
    const svc = this.appDb.db
      .select()
      .from(modelServices)
      .where(eq(modelServices.id, existing.serviceId))
      .get();
    const now = new Date().toISOString();
    const nextDefaultThinkingLevel =
      input.defaultThinkingLevel !== undefined
        ? (input.defaultThinkingLevel ? (normalizeThinkingLevel(input.defaultThinkingLevel) ?? "") : "")
        : existing.defaultThinkingLevel;
    const nextApi =
      input.api !== undefined
        ? (input.api ? (normalizeModelApi(input.api) ?? "") : "")
        : existing.api;
    const nextThinkingLevelMapJson =
      input.thinkingLevelMap !== undefined
        ? JSON.stringify(parseThinkingLevelMap(input.thinkingLevelMap))
        : existing.thinkingLevelMapJson;
    const nextCompatJson =
      input.compat !== undefined
        ? JSON.stringify(parseModelCompat(input.compat))
        : existing.compatJson;
    const updated = this.appDb.db
      .update(models)
      .set({
        modelId: input.modelId?.trim() || existing.modelId,
        name: input.name?.trim() || existing.name,
        modelType: input.modelType ?? existing.modelType,
        supportsText: input.supportsText ?? existing.supportsText,
        supportsImage: input.supportsImage ?? existing.supportsImage,
        supportsTools: input.supportsTools ?? existing.supportsTools,
        reasoning: input.reasoning ?? existing.reasoning,
        defaultThinkingLevel: nextDefaultThinkingLevel,
        api: nextApi,
        thinkingLevelMapJson: nextThinkingLevelMapJson,
        compatJson: nextCompatJson,
        contextTokens: input.contextTokens ?? existing.contextTokens,
        outputTokens: input.outputTokens ?? existing.outputTokens,
        dimensions: input.dimensions ?? existing.dimensions,
        enabled: input.enabled ?? existing.enabled,
        updatedAt: now,
      })
      .where(eq(models.id, id))
      .returning()
      .get();
    return this.toModelDto(updated, svc?.enabled ?? false);
  }

  deleteModel(id: number): boolean {
    const res = this.appDb.db.delete(models).where(eq(models.id, id)).returning().all();
    return res.length > 0;
  }

  resolveApiKey(apiKey?: string, secretRef?: string): string {
    if (apiKey && apiKey.trim().length > 0) return apiKey.trim();
    if (secretRef && secretRef.trim().length > 0) {
      const svc = this.appDb.db
        .select()
        .from(modelServices)
        .where(eq(modelServices.secretRef, secretRef.trim()))
        .get();
      if (svc?.apiKeyEnc) {
        return this.cipher.decrypt(svc.apiKeyEnc);
      }
    }
    return "";
  }

  async fetchRemoteModels(input: {
    baseUrl: string;
    apiKey?: string;
    secretRef?: string;
  }): Promise<{ id: string; name?: string }[]> {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    if (!baseUrl) throw new Error("baseUrl is required");
    const key = this.resolveApiKey(input.apiKey, input.secretRef);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (key) headers.Authorization = `Bearer ${key}`;

    const url = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      data?: Array<{ id?: string; name?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const arr = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    const seen = new Set<string>();
    const out: { id: string; name?: string }[] = [];
    for (const item of arr) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ id: item.id, ...(item.name ? { name: item.name } : {}) });
    }
    return out;
  }

  async testModel(input: {
    baseUrl: string;
    apiKey?: string;
    secretRef?: string;
    modelId: string;
    modelType?: ModelType;
    dimensions?: number;
  }): Promise<{ modelId: string; latencyMs: number; dimensions?: number }> {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const key = this.resolveApiKey(input.apiKey, input.secretRef);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (key) headers.Authorization = `Bearer ${key}`;

    const start = Date.now();
    if (input.modelType === "embedding") {
      const body: Record<string, unknown> = {
        model: input.modelId,
        input: "ping",
      };
      if (input.dimensions && input.dimensions > 0) {
        body.dimensions = input.dimensions;
      }
      const res = await fetch(`${baseUrl}/embeddings`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
      }
      const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const dim = json.data?.[0]?.embedding?.length;
      return {
        modelId: input.modelId,
        latencyMs: Date.now() - start,
        ...(dim ? { dimensions: dim } : {}),
      };
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: input.modelId,
        messages: [{ role: "user", content: "Reply with OK" }],
        max_tokens: 8,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    await res.json().catch(() => ({}));
    return {
      modelId: input.modelId,
      latencyMs: Date.now() - start,
    };
  }

  resolveModel(selector?: number | string): ResolvedModelCredential | null {
    const svcRows = this.appDb.db.select().from(modelServices).all();
    const modelRows = this.appDb.db.select().from(models).all();
    const svcMap = new Map(svcRows.map((s) => [s.id, s]));

    let match: (typeof modelRows)[number] | undefined;
    if (typeof selector === "number" && selector > 0) {
      match = modelRows.find((m) => m.id === selector);
    } else if (typeof selector === "string" && selector.trim()) {
      const raw = selector.trim();
      const hashIdx = raw.lastIndexOf("#");
      const s = hashIdx > 0 ? raw.slice(0, hashIdx).trim() : raw;
      const asNum = Number(s);
      if (Number.isInteger(asNum) && asNum > 0) {
        match = modelRows.find((m) => m.id === asNum);
      }
      if (!match) {
        match = modelRows.find(
          (m) =>
            m.modelId === s ||
            `${svcMap.get(m.serviceId)?.name}/${m.modelId}` === s ||
            m.name === s,
        );
      }
    }

    if (!match) {
      // Fallback to first enabled LLM model on an enabled service
      match = modelRows.find(
        (m) => m.enabled && m.modelType === "llm" && svcMap.get(m.serviceId)?.enabled,
      );
    }
    if (!match) return null;
    const svc = svcMap.get(match.serviceId);
    if (!svc) return null;

    return {
      numericId: match.id,
      serviceId: svc.id,
      serviceName: svc.name,
      baseUrl: svc.baseUrl,
      apiKey: svc.apiKeyEnc ? this.cipher.decrypt(svc.apiKeyEnc) : "",
      modelId: match.modelId,
      modelName: match.name,
      contextTokens: match.contextTokens,
      outputTokens: match.outputTokens,
      supportsTools: match.supportsTools,
      supportsImage: match.supportsImage,
      reasoning: Boolean(match.reasoning),
      defaultThinkingLevel: normalizeThinkingLevel(match.defaultThinkingLevel),
      api: normalizeModelApi(match.api),
      thinkingLevelMap: parseThinkingLevelMap(match.thinkingLevelMapJson),
      compat: parseModelCompat(match.compatJson),
    };
  }

  resolveEmbeddingModel(modelId?: number): ResolvedModelCredential | null {
    const svcRows = this.appDb.db.select().from(modelServices).all();
    const modelRows = this.appDb.db.select().from(models).all();
    const svcMap = new Map(svcRows.map((s) => [s.id, s]));

    let match: (typeof modelRows)[number] | undefined;
    if (typeof modelId === "number" && modelId > 0) {
      match = modelRows.find((m) => m.id === modelId && m.modelType === "embedding");
    }
    if (!match) {
      match = modelRows.find(
        (m) => m.enabled && m.modelType === "embedding" && svcMap.get(m.serviceId)?.enabled,
      );
    }
    if (!match) return null;
    const svc = svcMap.get(match.serviceId);
    if (!svc) return null;

    return {
      numericId: match.id,
      serviceId: svc.id,
      serviceName: svc.name,
      baseUrl: svc.baseUrl,
      apiKey: svc.apiKeyEnc ? this.cipher.decrypt(svc.apiKeyEnc) : "",
      modelId: match.modelId,
      modelName: match.name,
      contextTokens: match.contextTokens,
      outputTokens: match.outputTokens,
      supportsTools: false,
      supportsImage: false,
      reasoning: false,
      thinkingLevelMap: {},
      compat: {},
    };
  }

  private toModelDto(m: typeof models.$inferSelect, serviceEnabled: boolean): ModelDto {
    const thinkingLevelMap = parseThinkingLevelMap(m.thinkingLevelMapJson);
    const compat = parseModelCompat(m.compatJson);
    const defaultThinkingLevel = normalizeThinkingLevel(m.defaultThinkingLevel);
    const api = normalizeModelApi(m.api);
    return {
      id: m.id,
      serviceId: m.serviceId,
      modelId: m.modelId,
      name: m.name,
      modelType: (m.modelType as ModelType) || "llm",
      supportsText: m.supportsText,
      supportsImage: m.supportsImage,
      supportsTools: m.supportsTools,
      reasoning: Boolean(m.reasoning),
      ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
      ...(api ? { api } : {}),
      ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
      ...(Object.keys(compat).length > 0 ? { compat } : {}),
      contextTokens: m.contextTokens,
      outputTokens: m.outputTokens,
      dimensions: m.dimensions,
      enabled: m.enabled,
      usable: Boolean(m.enabled && serviceEnabled),
    };
  }
}
