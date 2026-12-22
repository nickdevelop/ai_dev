import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { prompts, type AppDb } from "../../db/index.ts";
import { apiError } from "../../infra/http.ts";

export function createPromptsRoutes(appDb: AppDb): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const type = (c.req.query("type") ?? "").trim();
    let rows = appDb.db.select().from(prompts).orderBy(desc(prompts.updatedAt)).all();
    if (type) {
      rows = rows.filter((r) => r.type === type);
    }
    if (q) {
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.content.toLowerCase().includes(q),
      );
    }
    return c.json({ prompts: rows });
  });

  app.get("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const row = appDb.db.select().from(prompts).where(eq(prompts.id, id)).get();
    if (!row) return apiError(c, 404, "not_found");
    return c.json(row);
  });

  app.post("/", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name || typeof body.content !== "string") {
      return apiError(c, 400, "invalid_request", "名称和内容不能为空");
    }
    const now = new Date().toISOString();
    const created = appDb.db
      .insert(prompts)
      .values({
        name: String(body.name).trim(),
        type: body.type === "flow" ? "flow" : "role",
        description: String(body.description ?? ""),
        content: body.content,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return c.json(created, 201);
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const existing = appDb.db.select().from(prompts).where(eq(prompts.id, id)).get();
    if (!existing) return apiError(c, 404, "not_found");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const now = new Date().toISOString();
    const updated = appDb.db
      .update(prompts)
      .set({
        name: body.name !== undefined ? String(body.name).trim() : existing.name,
        type: body.type === "flow" || body.type === "role" ? body.type : existing.type,
        description: body.description !== undefined ? String(body.description) : existing.description,
        content: body.content !== undefined ? String(body.content) : existing.content,
        updatedAt: now,
      })
      .where(eq(prompts.id, id))
      .returning()
      .get();
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    appDb.db.delete(prompts).where(eq(prompts.id, id)).run();
    return c.json({ ok: true });
  });

  return app;
}
