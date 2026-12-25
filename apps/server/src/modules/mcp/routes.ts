import { Hono } from "hono";
import type { McpService } from "./service.ts";
import { apiError } from "../../infra/http.ts";

export function createMcpRoutes(mcp: McpService): Hono {
  const app = new Hono();

  app.get("/overview", (c) => {
    const url = new URL(c.req.url);
    return c.json(mcp.getOverview(`${url.protocol}//${url.host}`));
  });

  app.put("/gateway/settings", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const url = new URL(c.req.url);
    return c.json(
      mcp.updateGatewaySettings(
        { enabled: Boolean(body.enabled), autoSyncAgents: Boolean(body.autoSyncAgents) },
        `${url.protocol}//${url.host}`,
      ),
    );
  });

  app.post("/gateway/token", (c) => {
    return c.json(mcp.revealGatewayToken());
  });

  app.post("/gateway/rotate-token", (c) => {
    return c.json(mcp.rotateGatewayToken());
  });

  app.post("/agents/:backend/sync", (c) => {
    return c.json(mcp.syncAgent(c.req.param("backend"), true));
  });

  app.delete("/agents/:backend/sync", (c) => {
    return c.json(mcp.syncAgent(c.req.param("backend"), false));
  });

  app.get("/servers", (c) => {
    return c.json({ servers: mcp.listServers() });
  });

  app.post("/servers/test", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    try {
      const res = await mcp.testServer(body);
      return c.json(res);
    } catch (err) {
      return apiError(c, 502, "mcp_test_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.post("/servers", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.slug || !body?.name) {
      return apiError(c, 400, "invalid_request", "slug 与 name 不能为空");
    }
    try {
      return c.json(mcp.createServer(body), 201);
    } catch (err) {
      return apiError(c, 400, "mcp_create_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.put("/servers/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const updated = mcp.updateServer(id, body);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.post("/servers/:id/reconnect", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const updated = await mcp.reconnectServer(id);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.delete("/servers/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    mcp.deleteServer(id);
    return c.body(null, 204);
  });

  app.put("/builtin/:slug", async (c) => {
    const slug = c.req.param("slug");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.enabled !== "boolean") {
      return apiError(c, 400, "invalid_request", "enabled (boolean) is required");
    }
    const updated = mcp.setBuiltinServerEnabled(slug, body.enabled);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.get("/tags", (c) => {
    const items = mcp.listTags(false);
    return c.json({ tags: items.map((t) => t.code), items });
  });

  app.post("/tags", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name) return apiError(c, 400, "invalid_request", "标签名称不能为空");
    try {
      const created = mcp.createTag({
        code: body.code,
        name: body.name,
        color: body.color,
      });
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "标签编码已存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/tags/:code", async (c) => {
    const code = c.req.param("code");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    try {
      const updated = mcp.updateTag(code, {
        name: body.name,
        color: body.color,
      });
      if (!updated) return apiError(c, 404, "not_found", "标签不存在");
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "cannot_edit_employee_tag") {
        return apiError(c, 403, "forbidden", "AI 员工隐藏标签不可手动修改");
      }
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.delete("/tags/:code", (c) => {
    const code = c.req.param("code");
    const force = c.req.query("force") === "1" || c.req.query("force") === "true";
    try {
      const res = mcp.deleteTag(code, force);
      if (!res) return apiError(c, 404, "not_found", "标签不存在");
      if (!res.deleted) {
        return c.json(
          {
            error: "tag_in_use",
            message: `该标签正在被 ${res.usageCount} 个工具使用，确认后将级联移除`,
            usageCount: res.usageCount,
            tools: res.tools,
          },
          409,
        );
      }
      return c.json({ ok: true, usageCount: res.usageCount });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "cannot_delete_system") {
        return apiError(c, 403, "forbidden", "内置全局标签不可删除");
      }
      if (msg === "cannot_delete_employee") {
        return apiError(c, 403, "forbidden", "AI 员工隐藏标签不可手动删除");
      }
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/roles/:roleId/tools", (c) => {
    const roleId = Number(c.req.param("roleId"));
    if (!Number.isInteger(roleId) || roleId <= 0) return apiError(c, 400, "invalid_id");
    return c.json({ tools: mcp.getRoleMcpTools(roleId) });
  });

  app.put("/roles/:roleId/tools", async (c) => {
    const roleId = Number(c.req.param("roleId"));
    if (!Number.isInteger(roleId) || roleId <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || !Array.isArray(body.tools)) {
      return apiError(c, 400, "invalid_request", "tools array is required");
    }
    try {
      const tools = mcp.setRoleMcpTools(roleId, body.tools);
      return c.json({ tools });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "role_not_found") return apiError(c, 404, "not_found", "AI 员工不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.get("/employee-tools", (c) => {
    return c.json({ tools: mcp.listEmployeeTools() });
  });

  app.post("/employee-tools", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    try {
      const created = mcp.createEmployeeTool(body);
      return c.json(created, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "工具名称已存在");
      if (msg === "role_not_found") return apiError(c, 404, "role_not_found", "绑定的 AI 员工不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.put("/employee-tools/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    try {
      const updated = mcp.updateEmployeeTool(id, body);
      if (!updated) return apiError(c, 404, "not_found", "员工 MCP 工具不存在");
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "already_exists") return apiError(c, 409, "already_exists", "工具名称已存在");
      if (msg === "role_not_found") return apiError(c, 404, "role_not_found", "绑定的 AI 员工不存在");
      return apiError(c, 400, "invalid_request", msg);
    }
  });

  app.delete("/employee-tools/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return apiError(c, 400, "invalid_id");
    const ok = mcp.deleteEmployeeTool(id);
    if (!ok) return apiError(c, 404, "not_found", "员工 MCP 工具不存在");
    return c.body(null, 204);
  });

  app.put("/server-tools/:slug", async (c) => {
    const slug = c.req.param("slug");
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.rawName) return apiError(c, 400, "invalid_request", "rawName is required");
    try {
      const updated = mcp.updateToolConfig(slug, body);
      if (!updated) return apiError(c, 404, "not_found");
      return c.json(updated);
    } catch (err) {
      return apiError(
        c,
        400,
        "mcp_server_disabled",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  return app;
}
