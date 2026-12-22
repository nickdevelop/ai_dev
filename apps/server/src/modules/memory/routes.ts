import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { MemoryService } from "./service.ts";

export function createMemoryRoutes(svc: MemoryService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const scope = c.req.query("scope") || undefined;
    const projectId = Number(c.req.query("projectId")) || undefined;
    const category = c.req.query("category") || undefined;
    const keyword = c.req.query("keyword") || undefined;
    const limit = Number(c.req.query("limit")) || undefined;
    const offset = Number(c.req.query("offset")) || undefined;
    return c.json(svc.listMemories({ scope, projectId, category, keyword, limit, offset }));
  });

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const created = await svc.createMemory({
        scope: typeof body.scope === "string" ? body.scope : "global",
        projectId: Number(body.projectId) || 0,
        category: typeof body.category === "string" ? body.category : "fact",
        title: String(body.title ?? ""),
        content: String(body.content ?? ""),
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        importance: Number(body.importance) || 3,
        dedupKey: typeof body.dedupKey === "string" ? body.dedupKey : undefined,
      });
      return c.json(created, 201);
    } catch (err) {
      return apiError(c, 400, "invalid_request", err instanceof Error ? err.message : String(err));
    }
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效记忆 ID");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await svc.updateMemory(id, {
      scope: typeof body.scope === "string" ? body.scope : undefined,
      projectId: body.projectId !== undefined ? Number(body.projectId) : undefined,
      category: typeof body.category === "string" ? body.category : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : undefined,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      importance: body.importance !== undefined ? Number(body.importance) : undefined,
    });
    if (!updated) return apiError(c, 404, "not_found", "记忆不存在");
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效记忆 ID");
    const ok = svc.deleteMemory(id);
    if (!ok) return apiError(c, 404, "not_found", "记忆不存在");
    return c.json({ deleted: true });
  });

  app.post("/search", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const results = await svc.searchMemories({
      query: String(body.query ?? ""),
      scope: typeof body.scope === "string" ? body.scope : undefined,
      projectId: body.projectId ? Number(body.projectId) : undefined,
      category: typeof body.category === "string" ? body.category : undefined,
      limit: body.limit ? Number(body.limit) : undefined,
      minScore: body.minScore !== undefined ? Number(body.minScore) : undefined,
    });
    return c.json({ results });
  });

  app.post("/reindex", async (c) => {
    const result = await svc.reindexAll();
    return c.json(result);
  });

  return app;
}

export function createMemorySettingsRoutes(svc: MemoryService): Hono {
  const app = new Hono();

  app.get("/", (c) => c.json(svc.getPolicy()));

  app.put("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return c.json(svc.updatePolicy(body as never));
  });

  return app;
}
