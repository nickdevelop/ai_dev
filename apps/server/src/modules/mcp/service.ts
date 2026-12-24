import { randomBytes } from "node:crypto";
import { whichBinary } from "../../infra/runtime.ts";
import { and, eq } from "drizzle-orm";
import {
  getAppConfig,
  mcpServers,
  mcpToolConfigs,
  setAppConfig,
  type AppDb,
} from "../../db/index.ts";
import { maskSecret, type SecretCipher } from "../../infra/crypto.ts";

export interface McpToolSummary {
  name: string;
  rawName: string;
  alias?: string;
  description?: string;
  rawDescription?: string;
  customDescription?: string;
  inputSchema?: unknown;
  readOnly: boolean;
  enabled: boolean;
  serverSlug: string;
  kind: string;
}

export interface McpServerDto {
  id: number;
  kind: string;
  slug: string;
  name: string;
  description: string;
  transport: string;
  enabled: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  timeoutSeconds?: number;
  envKeys?: string[];
  headerKeys?: string[];
  hasEnvSecrets: boolean;
  hasHeaderSecrets: boolean;
  status: string;
  lastError?: string;
  tools: McpToolSummary[];
  toolCount: number;
  enabledToolCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface McpServerInput {
  serverId?: number;
  slug: string;
  name: string;
  description?: string;
  transport: "stdio" | "http";
  enabled: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  timeoutSeconds?: number;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface GatewayAuthConfig {
  enabled: boolean;
  token: string;
  tokenError?: boolean;
}

interface GatewayConfig {
  enabled: boolean;
  autoSyncAgents: boolean;
  tokenEnc: string;
  syncedAgents: Record<string, { synced: boolean; configPath?: string; detail?: string }>;
}


export interface PlatformToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface PlatformToolProvider {
  slug: string;
  name: string;
  description: string;
  tools: PlatformToolDefinition[];
}

export interface EnabledMcpTool {
  serverSlug: string;
  kind: "builtin" | "external";
  rawName: string;
  exposedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AcpMcpServerSpec {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export class McpService {
  private platformProviders = new Map<string, PlatformToolProvider>();

  registerPlatformProvider(provider: PlatformToolProvider): void {
    this.platformProviders.set(provider.slug, provider);
  }

  constructor(
    private appDb: AppDb,
    private cipher: SecretCipher,
  ) {}

  private getGatewayConfig(): GatewayConfig {
    const existing = getAppConfig<GatewayConfig | null>(this.appDb, "mcp.gateway", null);
    if (existing && existing.tokenEnc) return existing;
    const rawToken = `mcp_${randomBytes(24).toString("hex")}`;
    const init: GatewayConfig = {
      enabled: true,
      autoSyncAgents: false,
      tokenEnc: this.cipher.encrypt(rawToken),
      syncedAgents: {},
    };
    setAppConfig(this.appDb, "mcp.gateway", init);
    return init;
  }

  private saveGatewayConfig(cfg: GatewayConfig): void {
    setAppConfig(this.appDb, "mcp.gateway", cfg);
  }

  getOverview(baseUrl = "http://127.0.0.1:8080") {
    const cfg = this.getGatewayConfig();
    const rawToken = this.cipher.decrypt(cfg.tokenEnc);
    const servers = this.listServers();
    const agents = [
      {
        backend: "builtin",
        label: "内置助手",
        supportsMcp: true,
        status: {
          synced: true,
          autoMounted: true,
          detail: "内置引擎自动挂载所有已启用的 MCP 服务",
        },
      },
      {
        backend: "opencode",
        label: "OpenCode",
        supportsMcp: true,
        status: {
          synced: Boolean(cfg.syncedAgents.opencode?.synced),
          configPath: cfg.syncedAgents.opencode?.configPath,
          detail: cfg.syncedAgents.opencode?.detail,
        },
      },
      {
        backend: "agy",
        label: "Antigravity",
        supportsMcp: true,
        status: {
          synced: Boolean(cfg.syncedAgents.agy?.synced),
          configPath: cfg.syncedAgents.agy?.configPath,
          detail: cfg.syncedAgents.agy?.detail,
        },
      },
    ];

    return {
      gatewayEnabled: cfg.enabled,
      autoSyncAgents: cfg.autoSyncAgents,
      gatewayUrl: `${baseUrl}/mcp`,
      tokenMasked: maskSecret(rawToken),
      stdioBridgeCommand: `curl -H "Authorization: Bearer <TOKEN>" ${baseUrl}/mcp`,
      servers,
      agents,
    };
  }

  updateGatewaySettings(input: { enabled: boolean; autoSyncAgents: boolean }, baseUrl?: string) {
    const cfg = this.getGatewayConfig();
    cfg.enabled = Boolean(input.enabled);
    cfg.autoSyncAgents = Boolean(input.autoSyncAgents);
    this.saveGatewayConfig(cfg);
    return this.getOverview(baseUrl);
  }

  revealGatewayToken(): { token: string } {
    const cfg = this.getGatewayConfig();
    return { token: this.cipher.decrypt(cfg.tokenEnc) };
  }

  getGatewayAuthConfig(): GatewayAuthConfig {
    const cfg = this.getGatewayConfig();
    if (!cfg.tokenEnc) {
      return { enabled: cfg.enabled, token: "", tokenError: true };
    }
    try {
      const token = this.cipher.decrypt(cfg.tokenEnc);
      if (!token) {
        return { enabled: cfg.enabled, token: "", tokenError: true };
      }
      return { enabled: cfg.enabled, token };
    } catch {
      return { enabled: cfg.enabled, token: "", tokenError: true };
    }
  }

  rotateGatewayToken(): { token: string; tokenMasked: string } {
    const cfg = this.getGatewayConfig();
    const token = `mcp_${randomBytes(24).toString("hex")}`;
    cfg.tokenEnc = this.cipher.encrypt(token);
    this.saveGatewayConfig(cfg);
    return { token, tokenMasked: maskSecret(token) };
  }

  syncAgent(backend: string, synced: boolean) {
    const cfg = this.getGatewayConfig();
    cfg.syncedAgents[backend] = {
      synced,
      detail: synced ? "已同步平台 MCP 网关配置" : "已取消同步",
    };
    this.saveGatewayConfig(cfg);
    return {
      backend,
      label: backend === "opencode" ? "OpenCode" : backend === "agy" ? "Antigravity" : backend,
      supportsMcp: true,
      status: cfg.syncedAgents[backend],
    };
  }

  listServers(): McpServerDto[] {
    const rows = this.appDb.db.select().from(mcpServers).all();
    const externalDtos = rows.map((r) => this.toDto(r));
    const builtinEnabledMap = this.getBuiltinEnabledMap();
    const builtinDtos: McpServerDto[] = [];
    let syntheticId = -1;
    for (const provider of this.platformProviders.values()) {
      const serverEnabled = builtinEnabledMap[provider.slug] !== false;
      const cfgRows = this.appDb.db
        .select()
        .from(mcpToolConfigs)
        .where(eq(mcpToolConfigs.serverSlug, provider.slug))
        .all();
      const cfgMap = new Map(cfgRows.map((c) => [c.rawName, c]));
      const tools: McpToolSummary[] = provider.tools.map((t) => {
        const cfg = cfgMap.get(t.name);
        const alias = cfg?.alias || "";
        return {
          name: alias || t.name,
          rawName: t.name,
          alias: alias || undefined,
          description: cfg?.customDescription || t.description,
          rawDescription: t.description,
          customDescription: cfg?.customDescription || undefined,
          inputSchema: t.inputSchema,
          readOnly: false,
          enabled: serverEnabled ? (cfg ? cfg.enabled : true) : false,
          serverSlug: provider.slug,
          kind: "builtin",
        };
      });
      builtinDtos.push({
        id: syntheticId--,
        kind: "builtin",
        slug: provider.slug,
        name: provider.name,
        description: provider.description,
        transport: "http",
        enabled: serverEnabled,
        hasEnvSecrets: false,
        hasHeaderSecrets: false,
        status: serverEnabled ? "connected" : "disabled",
        tools,
        toolCount: tools.length,
        enabledToolCount: serverEnabled ? tools.filter((t) => t.enabled).length : 0,
      });
    }
    return [...builtinDtos, ...externalDtos];
  }

  private getBuiltinEnabledMap(): Record<string, boolean> {
    const map = getAppConfig<Record<string, boolean> | null>(
      this.appDb,
      "mcp.builtin_enabled",
      null,
    );
    return map && typeof map === "object" ? map : {};
  }

  setBuiltinServerEnabled(slug: string, enabled: boolean): McpServerDto | null {
    if (!this.platformProviders.has(slug)) return null;
    const map = { ...this.getBuiltinEnabledMap(), [slug]: Boolean(enabled) };
    setAppConfig(this.appDb, "mcp.builtin_enabled", map);
    return this.listServers().find((s) => s.slug === slug) ?? null;
  }

  getEnabledTools(opts?: { allowedServerSlugs?: string[] }): EnabledMcpTool[] {
    const allowed =
      opts?.allowedServerSlugs && opts.allowedServerSlugs.length > 0
        ? new Set(opts.allowedServerSlugs)
        : null;
    const servers = this.listServers();
    const out: EnabledMcpTool[] = [];
    for (const srv of servers) {
      if (!srv.enabled) continue;
      if (allowed && !allowed.has(srv.slug)) continue;
      for (const tool of srv.tools) {
        if (!tool.enabled) continue;
        out.push({
          serverSlug: srv.slug,
          kind: srv.kind === "builtin" ? "builtin" : "external",
          rawName: tool.rawName,
          exposedName: tool.name || tool.rawName,
          description: tool.description || "",
          inputSchema: (tool.inputSchema as Record<string, unknown>) ?? {
            type: "object",
            properties: {},
          },
        });
      }
    }
    return out;
  }

  async callTool(exposedName: string, args: Record<string, unknown>): Promise<unknown> {
    const enabled = this.getEnabledTools();
    const target = enabled.find((t) => t.exposedName === exposedName || t.rawName === exposedName);
    if (!target) {
      throw new Error(`MCP tool not found or disabled: ${exposedName}`);
    }

    if (target.kind === "builtin") {
      const provider = this.platformProviders.get(target.serverSlug);
      const tool = provider?.tools.find((t) => t.name === target.rawName);
      if (!tool) {
        throw new Error(`Platform MCP tool handler missing: ${target.serverSlug}/${target.rawName}`);
      }
      return await tool.execute(args ?? {});
    }

    // External HTTP MCP server invocation
    const row = this.appDb.db
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.slug, target.serverSlug))
      .get();
    if (!row || !row.enabled) {
      throw new Error(`External MCP server unavailable: ${target.serverSlug}`);
    }
    if (row.transport !== "http" || !row.url) {
      throw new Error(`External MCP server ${row.slug} requires HTTP transport for gateway proxy`);
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (row.headersEnc) {
      try {
        Object.assign(headers, JSON.parse(this.cipher.decrypt(row.headersEnc)));
      } catch {
        // ignore
      }
    }
    const res = await fetch(row.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name: target.rawName, arguments: args ?? {} },
      }),
      signal: AbortSignal.timeout((row.timeoutSeconds || 30) * 1000),
    });
    if (!res.ok) {
      throw new Error(`External MCP tool call failed: HTTP ${res.status}`);
    }
    const data = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (data.error) {
      throw new Error(data.error.message || "External MCP tool call error");
    }
    return data.result;
  }

  getAcpMcpServers(baseUrl: string): AcpMcpServerSpec[] {
    const cfg = this.getGatewayAuthConfig();
    if (!cfg.enabled) return [];
    const tools = this.getEnabledTools();
    if (tools.length === 0) return [];
    const cleanBase = baseUrl.replace(/\/+$/, "");
    return [
      {
        type: "http",
        name: "dev-platform",
        url: `${cleanBase}/mcp`,
        headers: cfg.token
          ? [{ name: "Authorization", value: `Bearer ${cfg.token}` }]
          : [],
      },
    ];
  }

  getServerById(id: number): McpServerDto | null {
    const row = this.appDb.db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();
    return row ? this.toDto(row) : null;
  }

  createServer(input: McpServerInput): McpServerDto {
    const now = new Date().toISOString();
    const envEnc =
      input.env && Object.keys(input.env).length > 0
        ? this.cipher.encrypt(JSON.stringify(input.env))
        : "";
    const headersEnc =
      input.headers && Object.keys(input.headers).length > 0
        ? this.cipher.encrypt(JSON.stringify(input.headers))
        : "";

    const inserted = this.appDb.db
      .insert(mcpServers)
      .values({
        kind: "external",
        slug: input.slug.trim(),
        name: input.name.trim(),
        description: input.description ?? "",
        transport: input.transport || "stdio",
        enabled: input.enabled ?? true,
        command: input.command ?? "",
        argsJson: JSON.stringify(input.args ?? []),
        cwd: input.cwd ?? "",
        url: input.url ?? "",
        timeoutSeconds: input.timeoutSeconds ?? 30,
        envEnc,
        headersEnc,
        status: input.enabled ? "connected" : "disabled",
        lastError: "",
        toolsJson: "[]",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    return this.toDto(inserted);
  }

  updateServer(id: number, input: McpServerInput): McpServerDto | null {
    const existing = this.appDb.db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    const envEnc = input.env
      ? this.cipher.encrypt(JSON.stringify(input.env))
      : existing.envEnc;
    const headersEnc = input.headers
      ? this.cipher.encrypt(JSON.stringify(input.headers))
      : existing.headersEnc;

    const updated = this.appDb.db
      .update(mcpServers)
      .set({
        slug: input.slug?.trim() || existing.slug,
        name: input.name?.trim() || existing.name,
        description: input.description !== undefined ? input.description : existing.description,
        transport: input.transport || existing.transport,
        enabled: input.enabled ?? existing.enabled,
        command: input.command !== undefined ? input.command : existing.command,
        argsJson: input.args !== undefined ? JSON.stringify(input.args) : existing.argsJson,
        cwd: input.cwd !== undefined ? input.cwd : existing.cwd,
        url: input.url !== undefined ? input.url : existing.url,
        timeoutSeconds: input.timeoutSeconds ?? existing.timeoutSeconds,
        envEnc,
        headersEnc,
        status: (input.enabled ?? existing.enabled) ? existing.status : "disabled",
        updatedAt: now,
      })
      .where(eq(mcpServers.id, id))
      .returning()
      .get();

    return this.toDto(updated);
  }

  deleteServer(id: number): boolean {
    const res = this.appDb.db.delete(mcpServers).where(eq(mcpServers.id, id)).returning().all();
    return res.length > 0;
  }

  async testServer(input: McpServerInput): Promise<{ ok: boolean; tools: McpToolSummary[] }> {
    if (input.transport === "http") {
      if (!input.url) throw new Error("HTTP MCP Server URL is required");
      const res = await fetch(input.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(input.headers ?? {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "dev-platform", version: "2.0.0" },
          },
        }),
        signal: AbortSignal.timeout((input.timeoutSeconds ?? 15) * 1000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return { ok: true, tools: [] };
    }

    // stdio check: verify command exists
    if (!input.command?.trim()) {
      throw new Error("stdio MCP Server command is required");
    }
    const bin = whichBinary(input.command.trim());
    if (!bin && !input.command.includes("/") && !input.command.includes("\\")) {
      throw new Error(`未找到命令: ${input.command}`);
    }
    return { ok: true, tools: [] };
  }

  async reconnectServer(id: number): Promise<McpServerDto | null> {
    const existing = this.appDb.db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();
    if (!existing) return null;
    const now = new Date().toISOString();
    let status = "connected";
    let lastError = "";
    try {
      let args: string[] = [];
      try {
        args = JSON.parse(existing.argsJson);
      } catch {
        args = [];
      }
      await this.testServer({
        slug: existing.slug,
        name: existing.name,
        transport: (existing.transport as "stdio" | "http") || "stdio",
        enabled: existing.enabled,
        command: existing.command,
        args,
        cwd: existing.cwd,
        url: existing.url,
        timeoutSeconds: existing.timeoutSeconds,
      });
    } catch (err) {
      status = "error";
      lastError = err instanceof Error ? err.message : String(err);
    }

    const updated = this.appDb.db
      .update(mcpServers)
      .set({ status, lastError, updatedAt: now })
      .where(eq(mcpServers.id, id))
      .returning()
      .get();
    return this.toDto(updated);
  }

  updateToolConfig(
    slug: string,
    input: { rawName: string; enabled?: boolean; alias?: string; description?: string },
  ): McpServerDto | null {
    const srv = this.appDb.db.select().from(mcpServers).where(eq(mcpServers.slug, slug)).get();
    const isBuiltin = !srv && this.platformProviders.has(slug);
    if (!srv && !isBuiltin) return null;

    const serverEnabled = srv
      ? Boolean(srv.enabled)
      : this.getBuiltinEnabledMap()[slug] !== false;
    if (!serverEnabled && input.enabled === true) {
      throw new Error("所属能力已停用，请先启用该能力后再开启工具");
    }

    const existing = this.appDb.db
      .select()
      .from(mcpToolConfigs)
      .where(and(eq(mcpToolConfigs.serverSlug, slug), eq(mcpToolConfigs.rawName, input.rawName)))
      .get();

    if (existing) {
      this.appDb.db
        .update(mcpToolConfigs)
        .set({
          enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
          alias: input.alias !== undefined ? input.alias : existing.alias,
          customDescription:
            input.description !== undefined ? input.description : existing.customDescription,
        })
        .where(and(eq(mcpToolConfigs.serverSlug, slug), eq(mcpToolConfigs.rawName, input.rawName)))
        .run();
    } else {
      this.appDb.db
        .insert(mcpToolConfigs)
        .values({
          serverSlug: slug,
          rawName: input.rawName,
          enabled: input.enabled ?? true,
          alias: input.alias ?? "",
          customDescription: input.description ?? "",
        })
        .run();
    }

    if (srv) return this.toDto(srv);
    return this.listServers().find((s) => s.slug === slug) ?? null;
  }

  private toDto(r: typeof mcpServers.$inferSelect): McpServerDto {
    let args: string[] = [];
    try {
      args = JSON.parse(r.argsJson);
    } catch {
      args = [];
    }

    let envKeys: string[] = [];
    if (r.envEnc) {
      try {
        envKeys = Object.keys(JSON.parse(this.cipher.decrypt(r.envEnc)));
      } catch {
        envKeys = [];
      }
    }

    let headerKeys: string[] = [];
    if (r.headersEnc) {
      try {
        headerKeys = Object.keys(JSON.parse(this.cipher.decrypt(r.headersEnc)));
      } catch {
        headerKeys = [];
      }
    }

    let rawTools: Array<{ name: string; description?: string; inputSchema?: unknown; readOnly?: boolean }> = [];
    try {
      rawTools = JSON.parse(r.toolsJson);
    } catch {
      rawTools = [];
    }

    const overrides = this.appDb.db
      .select()
      .from(mcpToolConfigs)
      .where(eq(mcpToolConfigs.serverSlug, r.slug))
      .all();
    const overrideMap = new Map(overrides.map((o) => [o.rawName, o]));

    const tools: McpToolSummary[] = rawTools.map((t) => {
      const ov = overrideMap.get(t.name);
      return {
        name: ov?.alias || t.name,
        rawName: t.name,
        alias: ov?.alias || undefined,
        description: ov?.customDescription || t.description || "",
        rawDescription: t.description || "",
        customDescription: ov?.customDescription || undefined,
        inputSchema: t.inputSchema,
        readOnly: Boolean(t.readOnly),
        enabled: r.enabled ? (ov ? ov.enabled : true) : false,
        serverSlug: r.slug,
        kind: r.kind,
      };
    });

    return {
      id: r.id,
      kind: r.kind,
      slug: r.slug,
      name: r.name,
      description: r.description,
      transport: r.transport,
      enabled: r.enabled,
      command: r.command || undefined,
      args,
      cwd: r.cwd || undefined,
      url: r.url || undefined,
      timeoutSeconds: r.timeoutSeconds,
      envKeys,
      headerKeys,
      hasEnvSecrets: Boolean(r.envEnc),
      hasHeaderSecrets: Boolean(r.headersEnc),
      status: r.enabled ? r.status : "disabled",
      lastError: r.lastError || undefined,
      tools,
      toolCount: tools.length,
      enabledToolCount: tools.filter((t) => t.enabled).length,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
