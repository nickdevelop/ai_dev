import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { McpCallContext, McpService, McpSessionScope } from "./service.ts";

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/**
 * Mounts the unified platform MCP Streamable HTTP gateway at `/mcp`.
 * Protected by Bearer token configured in `McpService` gateway settings.
 */
export function createMcpGatewayRoutes(mcp: McpService): Hono {
  const app = new Hono();

  app.all("/", async (c) => {
    const cfg = mcp.getGatewayAuthConfig();
    if (!cfg.enabled) {
      return c.json(rpcError(null, -32000, "Platform MCP gateway is disabled"), 503);
    }

    // Fail-closed: always require a valid configured Bearer token.
    if (cfg.tokenError || !cfg.token) {
      return c.json(rpcError(null, -32001, "MCP gateway authentication token is unavailable"), 503);
    }
    const authHeader = c.req.header("Authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    let sessionScope: McpSessionScope | null = null;
    if (token.startsWith("mcs_")) {
      sessionScope = mcp.verifyScopedToken(token);
      if (!sessionScope) {
        return c.json(rpcError(null, -32001, "Invalid scoped MCP token"), 401);
      }
    } else if (!token || !tokensEqual(token, cfg.token)) {
      return c.json(rpcError(null, -32001, "Unauthorized MCP gateway token"), 401);
    }

    const callContext: McpCallContext = sessionScope
      ? {
          sessionId: sessionScope.sessionId,
          projectId: sessionScope.projectId,
          worktreeId: sessionScope.worktreeId,
          mcpTags: sessionScope.mcpTags,
          isEmployeeChild: sessionScope.isEmployeeChild,
        }
      : { fromGlobalToken: true };

    if (c.req.method === "GET") {
      return c.json({
        name: "dev-platform-mcp",
        version: "2.0.0",
        protocolVersion: "2024-11-05",
        status: "ok",
      });
    }

    if (c.req.method !== "POST") {
      return c.json(rpcError(null, -32600, "Method not allowed"), 405);
    }

    let req: JsonRpcRequest;
    try {
      req = (await c.req.json()) as JsonRpcRequest;
    } catch {
      return c.json(rpcError(null, -32700, "Parse error"), 400);
    }

    const method = req.method ?? "";
    const id = req.id;

    if (method === "notifications/initialized") {
      return c.body(null, 202);
    }

    if (method === "ping") {
      return c.json(rpcResult(id, {}));
    }

    if (method === "initialize") {
      return c.json(
        rpcResult(id, {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "dev-platform-mcp",
            version: "2.0.0",
          },
        }),
      );
    }

    if (method === "tools/list") {
      const tools = mcp
        .getEnabledTools(
          sessionScope
            ? {
                allowedTags: mcp.resolveEffectiveTags(
                  sessionScope.mcpTags,
                  sessionScope.isEmployeeChild,
                ),
                requireExplicitTags: sessionScope.isEmployeeChild,
                excludeEmployeeTools: sessionScope.isEmployeeChild,
              }
            : { excludeEmployeeTools: true },
        )
        .map((t) => ({
          name: t.exposedName,
          description: t.description,
          inputSchema: t.inputSchema ?? { type: "object", properties: {} },
        }));
      return c.json(rpcResult(id, { tools }));
    }

    if (method === "tools/call") {
      const params = (req.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      const toolName = String(params.name ?? "").trim();
      if (!toolName) {
        return c.json(rpcError(id, -32602, "Tool name is required"), 400);
      }
      try {
        const result = await mcp.callTool(toolName, params.arguments ?? {}, callContext);
        const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
        return c.json(
          rpcResult(id, {
            content: [{ type: "text", text }],
            isError: false,
          }),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return c.json(
          rpcResult(id, {
            content: [{ type: "text", text: `Error: ${msg}` }],
            isError: true,
          }),
        );
      }
    }

    return c.json(rpcError(id, -32601, `Method not found: ${method}`), 404);
  });

  return app;
}
