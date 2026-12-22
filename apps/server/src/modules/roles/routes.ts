import { Hono } from "hono";
import { apiError } from "../../infra/http.ts";
import type { RoleService } from "./service.ts";

export function createRoleRoutes(svc: RoleService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const q = c.req.query("q") || undefined;
    return c.json({ roles: svc.listRoles(q) });
  });

  app.get("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效角色 ID");
    const role = svc.getRole(id);
    if (!role) return apiError(c, 404, "not_found", "AI 员工不存在");
    return c.json(role);
  });

  app.post("/", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const created = svc.createRole(body as never);
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "AI 员工名称已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效角色 ID");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const updated = svc.updateRole(id, body as never);
      if (!updated) return apiError(c, 404, "not_found", "AI 员工不存在");
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "AI 员工名称已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.delete("/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id", "无效角色 ID");
    const ok = svc.deleteRole(id);
    if (!ok) return apiError(c, 404, "not_found", "AI 员工不存在");
    return c.json({ ok: true });
  });

  return app;
}
