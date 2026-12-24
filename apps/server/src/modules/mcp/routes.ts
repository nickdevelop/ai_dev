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
