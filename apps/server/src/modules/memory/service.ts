import { eq } from "drizzle-orm";
import { getAppConfig, memories, setAppConfig, type AppDb } from "../../db/index.ts";
import type { PlatformToolProvider } from "../mcp/service.ts";
import type { ModelConfigService } from "../models/service.ts";
import type { ProjectService } from "../projects/service.ts";

export interface MemoryItemDto {
  id: number;
  scope: string;
  projectId: number;
  projectName?: string;
  category: string;
  title: string;
  content: string;
  tags: string[];
  importance: number;
  source: string;
  sourceSessionId?: string;
  dedupKey?: string;
  hasEmbedding: boolean;
  embeddingModel?: string;
  hitCount: number;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryPolicyConfig {
  enabled: boolean;
  embeddingModelId: number;
  autoRecall: boolean;
  recallTopK: number;
  recallMinScore: number;
  autoExtract: boolean;
  extractModelId: number;
  updatedAt?: string;
}

export interface MemorySearchResult {
  memory: MemoryItemDto;
  score: number;
  matchReason: string;
}

const DEFAULT_POLICY: MemoryPolicyConfig = {
  enabled: true,
  embeddingModelId: 0,
  autoRecall: true,
  recallTopK: 5,
  recallMinScore: 0.35,
  autoExtract: false,
  extractModelId: 0,
};

function encodeFloat32(vec: number[]): Buffer {
  const arr = new Float32Array(vec);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function decodeFloat32(blob: unknown): Float32Array | null {
  if (!blob) return null;
  if (blob instanceof Uint8Array) {
    if (blob.byteLength === 0 || blob.byteLength % 4 !== 0) return null;
    const copy = new Uint8Array(blob.byteLength);
    copy.set(blob);
    return new Float32Array(copy.buffer);
  }
  return null;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function boostScore(importance: number, lastUsedAt: string, updatedAt: string): number {
  const imp = Math.min(5, Math.max(1, importance || 3)) / 5;
  const refStr = lastUsedAt && lastUsedAt > updatedAt ? lastUsedAt : updatedAt;
  const refTs = Date.parse(refStr) || Date.now();
  const days = Math.max(0, (Date.now() - refTs) / (1000 * 60 * 60 * 24));
  const recency = Math.exp(-days / 45);
  return 0.65 * imp + 0.35 * recency;
}

function lexicalScore(query: string, title: string, content: string, tags: string[]): number {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (terms.length === 0) return 0;
  const hayTitle = title.toLowerCase();
  const hayTags = tags.join(" ").toLowerCase();
  const hayBody = content.toLowerCase();
  let matched = 0;
  for (const term of terms) {
    if (hayTitle.includes(term) || hayTags.includes(term)) {
      matched += 1.0;
    } else if (hayBody.includes(term)) {
      matched += 0.7;
    }
  }
  return Math.min(1, matched / terms.length);
}

export class MemoryService {
  private vecCache = new Map<number, { model: string; vec: Float32Array }>();

  constructor(
    private readonly appDb: AppDb,
    private readonly models: ModelConfigService,
    private readonly projects: ProjectService,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.warmVectorCache();
  }

  private warmVectorCache(): void {
    const rows = this.appDb.db.select().from(memories).all();
    for (const r of rows) {
      const vec = decodeFloat32(r.embeddingBlob);
      if (vec && vec.length > 0) {
        this.vecCache.set(r.id, { model: r.embeddingModel, vec });
      }
    }
  }

  getPolicy(): MemoryPolicyConfig {
    return getAppConfig<MemoryPolicyConfig>(this.appDb, "settings.memory_policy", DEFAULT_POLICY);
  }

  updatePolicy(input: Partial<MemoryPolicyConfig>): MemoryPolicyConfig {
    const cur = this.getPolicy();
    const next: MemoryPolicyConfig = {
      enabled: input.enabled ?? cur.enabled,
      embeddingModelId: Number(input.embeddingModelId ?? cur.embeddingModelId) || 0,
      autoRecall: input.autoRecall ?? cur.autoRecall,
      recallTopK: Math.max(1, Math.min(20, Number(input.recallTopK ?? cur.recallTopK) || 5)),
      recallMinScore: Math.max(0, Math.min(1, Number(input.recallMinScore ?? cur.recallMinScore) || 0.35)),
      autoExtract: input.autoExtract ?? cur.autoExtract,
      extractModelId: Number(input.extractModelId ?? cur.extractModelId) || 0,
      updatedAt: new Date().toISOString(),
    };
    setAppConfig(this.appDb, "settings.memory_policy", next);
    return next;
  }

  private async computeEmbedding(text: string): Promise<{ model: string; vec: Float32Array } | null> {
    const policy = this.getPolicy();
    const resolved = this.models.resolveEmbeddingModel(policy.embeddingModelId || undefined);
    if (!resolved) return null;
    const baseUrl = resolved.baseUrl.replace(/\/+$/, "");
    const url = baseUrl.endsWith("/embeddings") ? baseUrl : `${baseUrl}/embeddings`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (resolved.apiKey) headers.Authorization = `Bearer ${resolved.apiKey}`;
    try {
      const res = await this.fetcher(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: resolved.modelId, input: text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const rawVec = data.data?.[0]?.embedding;
      if (!Array.isArray(rawVec) || rawVec.length === 0) return null;
      return { model: resolved.modelId, vec: new Float32Array(rawVec) };
    } catch {
      return null;
    }
  }

  private toDto(row: typeof memories.$inferSelect, projectMap?: Map<number, string>): MemoryItemDto {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(row.tagsJson || "[]");
      if (Array.isArray(parsed)) tags = parsed.map((t) => String(t));
    } catch {
      tags = [];
    }
    const projectName =
      row.projectId > 0
        ? projectMap?.get(row.projectId) ?? this.projects.getProject(row.projectId)?.name
        : undefined;
    return {
      id: row.id,
      scope: row.scope,
      projectId: row.projectId,
      ...(projectName ? { projectName } : {}),
      category: row.category,
      title: row.title,
      content: row.content,
      tags,
      importance: row.importance,
      source: row.source,
      ...(row.sourceSessionId ? { sourceSessionId: row.sourceSessionId } : {}),
      ...(row.dedupKey ? { dedupKey: row.dedupKey } : {}),
      hasEmbedding: Boolean(row.embeddingDim > 0 || this.vecCache.has(row.id)),
      ...(row.embeddingModel ? { embeddingModel: row.embeddingModel } : {}),
      hitCount: row.hitCount,
      ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listMemories(query: {
    scope?: string;
    projectId?: number;
    category?: string;
    keyword?: string;
    limit?: number;
    offset?: number;
  } = {}): { memories: MemoryItemDto[]; total: number } {
    const projectMap = new Map(this.projects.listProjects().map((p) => [p.id, p.name]));
    let rows = this.appDb.db.select().from(memories).all();
    if (query.scope) rows = rows.filter((r) => r.scope === query.scope);
    if (query.projectId && query.projectId > 0) rows = rows.filter((r) => r.projectId === query.projectId);
    if (query.category) rows = rows.filter((r) => r.category === query.category);
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.title.toLowerCase().includes(kw) ||
          r.content.toLowerCase().includes(kw) ||
          r.tagsJson.toLowerCase().includes(kw),
      );
    }
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);
    const total = rows.length;
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.max(1, Math.min(200, query.limit ?? 50));
    const slice = rows.slice(offset, offset + limit);
    return {
      memories: slice.map((r) => this.toDto(r, projectMap)),
      total,
    };
  }

  async createMemory(input: {
    scope?: string;
    projectId?: number;
    category?: string;
    title: string;
    content: string;
    tags?: string[];
    importance?: number;
    source?: string;
    sourceSessionId?: string;
    dedupKey?: string;
  }): Promise<MemoryItemDto> {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title || !content) throw new Error("title_and_content_required");

    const now = new Date().toISOString();
    const tags = Array.isArray(input.tags)
      ? input.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const scope = input.scope === "project" ? "project" : "global";
    const projectId = scope === "project" ? Number(input.projectId) || 0 : 0;
    const importance = Math.min(5, Math.max(1, Number(input.importance) || 3));

    const emb = await this.computeEmbedding(`${title}\n${content}\n${tags.join(" ")}`);

    const inserted = this.appDb.db
      .insert(memories)
      .values({
        scope,
        projectId,
        category: input.category || "fact",
        title,
        content,
        tagsJson: JSON.stringify(tags),
        importance,
        source: input.source || "manual",
        sourceSessionId: input.sourceSessionId || "",
        dedupKey: input.dedupKey || "",
        embeddingBlob: emb ? encodeFloat32(Array.from(emb.vec)) : null,
        embeddingModel: emb?.model ?? "",
        embeddingDim: emb?.vec.length ?? 0,
        hitCount: 0,
        lastUsedAt: "",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    if (emb) {
      this.vecCache.set(inserted.id, emb);
    }
    return this.toDto(inserted);
  }

  async updateMemory(
    id: number,
    input: {
      scope?: string;
      projectId?: number;
      category?: string;
      title?: string;
      content?: string;
      tags?: string[];
      importance?: number;
    },
  ): Promise<MemoryItemDto | null> {
    const existing = this.appDb.db.select().from(memories).where(eq(memories.id, id)).get();
    if (!existing) return null;

    const title = input.title !== undefined ? input.title.trim() : existing.title;
    const content = input.content !== undefined ? input.content.trim() : existing.content;
    const tags =
      input.tags !== undefined
        ? input.tags.map((t) => String(t).trim()).filter(Boolean)
        : (JSON.parse(existing.tagsJson || "[]") as string[]);
    const scope = input.scope !== undefined ? (input.scope === "project" ? "project" : "global") : existing.scope;
    const projectId = scope === "project" ? Number(input.projectId ?? existing.projectId) || 0 : 0;
    const importance =
      input.importance !== undefined ? Math.min(5, Math.max(1, Number(input.importance) || 3)) : existing.importance;

    const textChanged = title !== existing.title || content !== existing.content;
    const emb = textChanged
      ? await this.computeEmbedding(`${title}\n${content}\n${tags.join(" ")}`)
      : null;

    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(memories)
      .set({
        scope,
        projectId,
        category: input.category ?? existing.category,
        title,
        content,
        tagsJson: JSON.stringify(tags),
        importance,
        ...(emb
          ? {
              embeddingBlob: encodeFloat32(Array.from(emb.vec)),
              embeddingModel: emb.model,
              embeddingDim: emb.vec.length,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(memories.id, id))
      .returning()
      .get();

    if (emb) {
      this.vecCache.set(id, emb);
    }
    return this.toDto(updated);
  }

  deleteMemory(id: number): boolean {
    const res = this.appDb.db.delete(memories).where(eq(memories.id, id)).returning().all();
    this.vecCache.delete(id);
    return res.length > 0;
  }

  async searchMemories(input: {
    query: string;
    scope?: string;
    projectId?: number;
    category?: string;
    limit?: number;
    minScore?: number;
  }): Promise<MemorySearchResult[]> {
    const q = input.query.trim();
    if (!q) return [];
    const policy = this.getPolicy();
    const limit = Math.max(1, Math.min(20, input.limit ?? policy.recallTopK ?? 5));
    const minScore = input.minScore ?? policy.recallMinScore ?? 0.25;

    const queryEmb = await this.computeEmbedding(q);
    const projectMap = new Map(this.projects.listProjects().map((p) => [p.id, p.name]));

    let rows = this.appDb.db.select().from(memories).all();
    if (input.scope) rows = rows.filter((r) => r.scope === input.scope);
    if (input.projectId && input.projectId > 0) {
      rows = rows.filter((r) => r.scope === "global" || r.projectId === input.projectId);
    }
    if (input.category) rows = rows.filter((r) => r.category === input.category);

    const results: MemorySearchResult[] = [];
    for (const r of rows) {
      const dto = this.toDto(r, projectMap);
      const lex = lexicalScore(q, dto.title, dto.content, dto.tags);
      const boost = boostScore(dto.importance, r.lastUsedAt, r.updatedAt);

      let sem = 0;
      const cached = this.vecCache.get(r.id);
      if (queryEmb && cached && cached.vec.length === queryEmb.vec.length) {
        sem = Math.max(0, cosineSimilarity(queryEmb.vec, cached.vec));
      }

      const combined = sem > 0 ? 0.65 * sem + 0.2 * lex + 0.15 * boost : 0.8 * lex + 0.2 * boost;
      if (combined < minScore && lex === 0) continue;
      results.push({
        memory: dto,
        score: Number(combined.toFixed(4)),
        matchReason: sem > 0 ? (lex > 0 ? "hybrid" : "semantic") : "keyword",
      });
    }

    results.sort((a, b) => b.score - a.score);
    const top = results.slice(0, limit);

    // Record hit count & lastUsedAt
    const now = new Date().toISOString();
    for (const item of top) {
      this.appDb.db
        .update(memories)
        .set({ hitCount: item.memory.hitCount + 1, lastUsedAt: now })
        .where(eq(memories.id, item.memory.id))
        .run();
    }
    return top;
  }

  async reindexAll(): Promise<{ total: number; updated: number; skipped: number; failed: number }> {
    const rows = this.appDb.db.select().from(memories).all();
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of rows) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(r.tagsJson || "[]");
      } catch {
        tags = [];
      }
      const emb = await this.computeEmbedding(`${r.title}\n${r.content}\n${tags.join(" ")}`);
      if (!emb) {
        failed += 1;
        continue;
      }
      this.appDb.db
        .update(memories)
        .set({
          embeddingBlob: encodeFloat32(Array.from(emb.vec)),
          embeddingModel: emb.model,
          embeddingDim: emb.vec.length,
        })
        .where(eq(memories.id, r.id))
        .run();
      this.vecCache.set(r.id, emb);
      updated += 1;
    }
    return { total: rows.length, updated, skipped, failed };
  }

  async buildRecallPrompt(query: string, projectId?: number): Promise<string> {
    const policy = this.getPolicy();
    if (!policy.enabled || !policy.autoRecall || !query.trim()) return "";
    const hits = await this.searchMemories({
      query,
      projectId,
      limit: policy.recallTopK,
      minScore: policy.recallMinScore,
    });
    if (hits.length === 0) return "";
    const lines = [
      "<recalled_memories>",
      ...hits.map(
        (h) =>
          `- [${h.memory.category}] ${h.memory.title}: ${h.memory.content}`,
      ),
      "</recalled_memories>",
    ];
    return lines.join("\n");
  }

  buildMcpProvider(): PlatformToolProvider {
    return {
      slug: "memory",
      name: "平台记忆库",
      description: "检索、保存与管理跨会话长期记忆（用户偏好、事实、决策与经验）",
      tools: [
        {
          name: "memory_search",
          description: "按语义与关键词混合检索长期记忆",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string", description: "检索问题或关键词" },
              scope: { type: "string", enum: ["global", "project"], description: "可选作用域" },
              projectId: { type: "number", description: "可选项目 ID" },
              limit: { type: "number", description: "返回条数，默认 5" },
            },
            required: ["query"],
          },
          execute: async (args) => ({
            results: await this.searchMemories({
              query: String(args.query ?? ""),
              scope: args.scope ? String(args.scope) : undefined,
              projectId: args.projectId ? Number(args.projectId) : undefined,
              limit: args.limit ? Number(args.limit) : undefined,
            }),
          }),
        },
        {
          name: "memory_save",
          description: "保存一条值得长期记住的偏好、事实、架构决策或经验",
          inputSchema: {
            type: "object",
            properties: {
              title: { type: "string", description: "简短标题" },
              content: { type: "string", description: "记忆内容" },
              scope: { type: "string", enum: ["global", "project"], description: "global 或 project" },
              projectId: { type: "number", description: "project 作用域下的项目 ID" },
              category: {
                type: "string",
                enum: ["preference", "fact", "decision", "experience"],
                description: "分类",
              },
              tags: { type: "array", items: { type: "string" }, description: "标签" },
              importance: { type: "number", description: "重要度 1-5" },
            },
            required: ["title", "content"],
          },
          execute: async (args) =>
            this.createMemory({
              title: String(args.title ?? ""),
              content: String(args.content ?? ""),
              scope: args.scope ? String(args.scope) : "global",
              projectId: args.projectId ? Number(args.projectId) : 0,
              category: args.category ? String(args.category) : "fact",
              tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
              importance: args.importance ? Number(args.importance) : 3,
              source: "agent",
            }),
        },
        {
          name: "memory_delete",
          description: "按 ID 删除一条过时或错误的记忆",
          inputSchema: {
            type: "object",
            properties: {
              id: { type: "number", description: "记忆 ID" },
            },
            required: ["id"],
          },
          execute: (args) => ({ deleted: this.deleteMemory(Number(args.id) || 0) }),
        },
      ],
    };
  }
}
