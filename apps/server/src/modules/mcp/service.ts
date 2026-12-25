import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { whichBinary } from "../../infra/runtime.ts";
import { and, eq } from "drizzle-orm";
import {
  agentRoles,
  employeeMcpTools,
  getAppConfig,
  mcpServers,
  mcpTags,
  mcpToolConfigs,
  setAppConfig,
  type AppDb,
} from "../../db/index.ts";
import { maskSecret, type SecretCipher } from "../../infra/crypto.ts";

export const EMPLOYEE_MCP_SERVER_SLUG = "employees";
export const GLOBAL_MCP_TAG_CODE = "global";
export const EMPLOYEE_TAG_PREFIX = "emp_role_";
const TOOL_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TAG_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const DEFAULT_EMPLOYEE_TIMEOUT_SECONDS = 900; // 15 minutes
const MIN_EMPLOYEE_TIMEOUT_SECONDS = 60; // 1 minute
const MAX_EMPLOYEE_TIMEOUT_SECONDS = 1800; // 30 minutes
const EMPLOYEE_TOOL_GUIDANCE_SUFFIX =
  "\n\n[委派与追问规则] 仅当新问题强依赖上一轮子会话上下文时才传入 child_session_id 进行追问；若任务相对独立或与前文无关，请留空以新建子会话。";

export function getEmployeeHiddenTagCode(roleId: number): string {
  return `${EMPLOYEE_TAG_PREFIX}${roleId}`;
}

export function isHiddenEmployeeTag(code: string): boolean {
  return code.startsWith(EMPLOYEE_TAG_PREFIX);
}

export interface McpTagDto {
  code: string;
  name: string;
  color: string;
  kind: "system" | "custom" | "employee";
  roleId?: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMcpTagInput {
  code?: string;
  name: string;
  color?: string;
}

export interface UpdateMcpTagInput {
  name?: string;
  color?: string;
}

export interface McpToolRef {
  serverSlug: string;
  rawName: string;
}

export interface McpToolSummary {
  name: string;
  rawName: string;
  alias?: string;
  description?: string;
  rawDescription?: string;
  customDescription?: string;
  tags: string[];
  inputSchema?: unknown;
  readOnly: boolean;
  enabled: boolean;
  serverSlug: string;
  kind: string;
  employeeToolId?: number;
  roleId?: number;
  roleName?: string;
  roleBackend?: string;
  roleModel?: string;
  timeoutSeconds?: number;
}

export interface EmployeeMcpToolDto {
  id: number;
  toolName: string;
  roleId: number;
  roleName: string;
  roleBackend: string;
  roleModel: string;
  roleIcon?: string;
  roleColor?: string;
  description: string;
  enabled: boolean;
  tags: string[];
  timeoutSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeMcpToolInput {
  toolName?: string;
  roleId?: number;
  description?: string;
  enabled?: boolean;
  tags?: string[];
  timeoutSeconds?: number;
}

export interface McpSessionScope {
  mode: "session";
  sessionId: string;
  projectId: number;
  worktreeId?: number;
  mcpTags: string[];
  isEmployeeChild: boolean;
}

export interface McpCallContext {
  sessionId?: string;
  projectId?: number;
  worktreeId?: number;
  mcpTags?: string[];
  isEmployeeChild?: boolean;
  fromGlobalToken?: boolean;
}

export type EmployeeToolExecutor = (
  tool: EmployeeMcpToolDto,
  args: Record<string, unknown>,
  context: McpCallContext,
) => Promise<unknown>;

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, 48);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function clampEmployeeTimeoutSeconds(raw: unknown, fallback = DEFAULT_EMPLOYEE_TIMEOUT_SECONDS): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(MAX_EMPLOYEE_TIMEOUT_SECONDS, Math.max(MIN_EMPLOYEE_TIMEOUT_SECONDS, Math.round(n)));
}

function parseTagsJson(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    return normalizeTags(JSON.parse(raw));
  } catch {
    return [];
  }
}

function stripHiddenTags(tags: string[]): string[] {
  return tags.filter((t) => !isHiddenEmployeeTag(t));
}

function keepHiddenTags(tags: string[]): string[] {
  return tags.filter((t) => isHiddenEmployeeTag(t));
}

function generateTagCode(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  const suffix = randomBytes(3).toString("hex");
  return ascii ? `${ascii}_${suffix}` : `tag_${suffix}`;
}

export const EMPLOYEE_TOOL_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      description: "交给该 AI 员工的任务描述或追问内容",
    },
    child_session_id: {
      type: "string",
      description: "可选：仅当新问题强依赖上一轮子会话上下文时传入；无关任务请留空以新建子会话",
    },
  },
  required: ["prompt"],
};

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
  tags: string[];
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
  private employeeExecutor?: EmployeeToolExecutor;

  registerPlatformProvider(provider: PlatformToolProvider): void {
    this.platformProviders.set(provider.slug, provider);
  }

  setEmployeeToolExecutor(executor: EmployeeToolExecutor): void {
    this.employeeExecutor = executor;
  }

  constructor(
    private appDb: AppDb,
    private cipher: SecretCipher,
  ) {
    this.ensureGlobalTag();
  }

  private ensureGlobalTag(): void {
    const existing = this.appDb.db
      .select()
      .from(mcpTags)
      .where(eq(mcpTags.code, GLOBAL_MCP_TAG_CODE))
      .get();
    if (!existing) {
      const now = new Date().toISOString();
      this.appDb.db
        .insert(mcpTags)
        .values({
          code: GLOBAL_MCP_TAG_CODE,
          name: "默认",
          color: "",
          kind: "system",
          roleId: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
  }

  ensureEmployeeTag(roleId: number, roleName: string): string {
    const code = getEmployeeHiddenTagCode(roleId);
    const now = new Date().toISOString();
    const existing = this.appDb.db.select().from(mcpTags).where(eq(mcpTags.code, code)).get();
    if (!existing) {
      this.appDb.db
        .insert(mcpTags)
        .values({
          code,
          name: roleName || `AI员工#${roleId}`,
          color: "",
          kind: "employee",
          roleId,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } else if (roleName && existing.name !== roleName) {
      this.appDb.db
        .update(mcpTags)
        .set({ name: roleName, updatedAt: now })
        .where(eq(mcpTags.code, code))
        .run();
    }
    return code;
  }

  removeEmployeeTag(roleId: number): void {
    const code = getEmployeeHiddenTagCode(roleId);
    this.removeTagCodeFromAllTools(code);
    this.appDb.db.delete(mcpTags).where(eq(mcpTags.code, code)).run();
  }

  private removeTagCodeFromAllTools(code: string): void {
    const cfgRows = this.appDb.db.select().from(mcpToolConfigs).all();
    for (const row of cfgRows) {
      const tags = parseTagsJson(row.tagsJson);
      if (!tags.includes(code)) continue;
      const next = tags.filter((t) => t !== code);
      this.appDb.db
        .update(mcpToolConfigs)
        .set({ tagsJson: JSON.stringify(next) })
        .where(
          and(
            eq(mcpToolConfigs.serverSlug, row.serverSlug),
            eq(mcpToolConfigs.rawName, row.rawName),
          ),
        )
        .run();
    }
    const empRows = this.appDb.db.select().from(employeeMcpTools).all();
    for (const row of empRows) {
      const tags = parseTagsJson(row.tagsJson);
      if (!tags.includes(code)) continue;
      const next = tags.filter((t) => t !== code);
      this.appDb.db
        .update(employeeMcpTools)
        .set({ tagsJson: JSON.stringify(next), updatedAt: new Date().toISOString() })
        .where(eq(employeeMcpTools.id, row.id))
        .run();
    }
  }

  private computeTagUsage(): Map<string, string[]> {
    const usage = new Map<string, string[]>();
    const add = (tag: string, ref: string) => {
      let arr = usage.get(tag);
      if (!arr) {
        arr = [];
        usage.set(tag, arr);
      }
      arr.push(ref);
    };
    const cfgRows = this.appDb.db.select().from(mcpToolConfigs).all();
    for (const row of cfgRows) {
      for (const tag of parseTagsJson(row.tagsJson)) {
        add(tag, `${row.serverSlug}/${row.rawName}`);
      }
    }
    const empRows = this.appDb.db.select().from(employeeMcpTools).all();
    for (const row of empRows) {
      for (const tag of parseTagsJson(row.tagsJson)) {
        add(tag, `${EMPLOYEE_MCP_SERVER_SLUG}/${row.toolName}`);
      }
    }
    return usage;
  }

  resolveEffectiveTags(tags?: string[], isEmployeeChild?: boolean): string[] {
    const normalized = normalizeTags(tags);
    if (isEmployeeChild) {
      // Option A: AI employee child sessions strictly receive only their own hidden tag tools
      return normalized.filter((t) => isHiddenEmployeeTag(t));
    }
    // Normal sessions: always include `global` alongside any selected visible tag
    const visible = normalized.filter((t) => !isHiddenEmployeeTag(t));
    const set = new Set<string>([GLOBAL_MCP_TAG_CODE, ...visible]);
    return [...set];
  }

  private deriveScopedKey(gatewayToken: string): Buffer {
    return createHmac("sha256", gatewayToken).update("dev-platform-mcp-session-scope-v1").digest();
  }

  createScopedToken(scope: Omit<McpSessionScope, "mode">): string {
    const auth = this.getGatewayAuthConfig();
    if (!auth.token) {
      throw new Error("MCP gateway authentication token is unavailable");
    }
    const payload: McpSessionScope = {
      mode: "session",
      sessionId: scope.sessionId,
      projectId: scope.projectId,
      ...(scope.worktreeId ? { worktreeId: scope.worktreeId } : {}),
      mcpTags: normalizeTags(scope.mcpTags),
      isEmployeeChild: Boolean(scope.isEmployeeChild),
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = createHmac("sha256", this.deriveScopedKey(auth.token))
      .update(encoded)
      .digest("base64url");
    return `mcs_${encoded}.${sig}`;
  }

  verifyScopedToken(token: string): McpSessionScope | null {
    if (!token.startsWith("mcs_")) return null;
    const auth = this.getGatewayAuthConfig();
    if (!auth.token || auth.tokenError) return null;
    const rest = token.slice(4);
    const dot = rest.indexOf(".");
    if (dot <= 0) return null;
    const encoded = rest.slice(0, dot);
    const sig = rest.slice(dot + 1);
    const expected = createHmac("sha256", this.deriveScopedKey(auth.token))
      .update(encoded)
      .digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as McpSessionScope;
      if (parsed?.mode !== "session" || !parsed.sessionId || !Number.isInteger(parsed.projectId)) {
        return null;
      }
      return {
        mode: "session",
        sessionId: String(parsed.sessionId),
        projectId: Number(parsed.projectId),
        worktreeId: parsed.worktreeId ? Number(parsed.worktreeId) : undefined,
        mcpTags: normalizeTags(parsed.mcpTags),
        isEmployeeChild: Boolean(parsed.isEmployeeChild),
      };
    } catch {
      return null;
    }
  }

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
          tags: stripHiddenTags(parseTagsJson(cfg?.tagsJson)),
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

    // Dynamic built-in capability: AI 员工 MCP 能力（默认为空，按需映射工具）
    const empEnabled = builtinEnabledMap[EMPLOYEE_MCP_SERVER_SLUG] !== false;
    const empTools = this.listEmployeeTools();
    const empToolSummaries: McpToolSummary[] = empTools.map((et) => ({
      name: et.toolName,
      rawName: et.toolName,
      description: `${et.description || `委派任务给 AI 员工「${et.roleName}」`}${EMPLOYEE_TOOL_GUIDANCE_SUFFIX}`,
      rawDescription: et.description || `委派任务给 AI 员工「${et.roleName}」`,
      customDescription: et.description || undefined,
      tags: stripHiddenTags(et.tags),
      inputSchema: EMPLOYEE_TOOL_INPUT_SCHEMA,
      readOnly: false,
      enabled: empEnabled ? et.enabled : false,
      serverSlug: EMPLOYEE_MCP_SERVER_SLUG,
      kind: "builtin",
      employeeToolId: et.id,
      roleId: et.roleId,
      roleName: et.roleName,
      roleBackend: et.roleBackend,
      roleModel: et.roleModel,
      timeoutSeconds: et.timeoutSeconds,
    }));
    builtinDtos.push({
      id: syntheticId--,
      kind: "builtin",
      slug: EMPLOYEE_MCP_SERVER_SLUG,
      name: "AI 员工",
      description: "默认为空；可动态创建定制 MCP 工具并映射到指定 AI 员工，支持受控追问与硬性防套娃。",
      transport: "http",
      enabled: empEnabled,
      hasEnvSecrets: false,
      hasHeaderSecrets: false,
      status: empEnabled ? "connected" : "disabled",
      tools: empToolSummaries,
      toolCount: empToolSummaries.length,
      enabledToolCount: empEnabled ? empToolSummaries.filter((t) => t.enabled).length : 0,
    });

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
    if (!this.platformProviders.has(slug) && slug !== EMPLOYEE_MCP_SERVER_SLUG) return null;
    const map = { ...this.getBuiltinEnabledMap(), [slug]: Boolean(enabled) };
    setAppConfig(this.appDb, "mcp.builtin_enabled", map);
    return this.listServers().find((s) => s.slug === slug) ?? null;
  }

  listTags(includeHidden = false): McpTagDto[] {
    this.ensureGlobalTag();
    const rows = this.appDb.db.select().from(mcpTags).all();
    const usage = this.computeTagUsage();
    const filtered = includeHidden ? rows : rows.filter((r) => r.kind !== "employee");
    filtered.sort((a, b) => {
      if (a.code === GLOBAL_MCP_TAG_CODE) return -1;
      if (b.code === GLOBAL_MCP_TAG_CODE) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    return filtered.map((r) => ({
      code: r.code,
      name: r.name,
      color: r.color,
      kind: (r.kind as McpTagDto["kind"]) || "custom",
      ...(r.roleId ? { roleId: r.roleId } : {}),
      usageCount: usage.get(r.code)?.length ?? 0,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  getAllTags(): string[] {
    return this.listTags(false).map((t) => t.code);
  }

  createTag(input: CreateMcpTagInput): McpTagDto {
    this.ensureGlobalTag();
    const name = String(input.name ?? "").trim().slice(0, 32);
    if (!name) {
      throw new Error("标签名称不能为空");
    }
    let code = String(input.code ?? "").trim();
    if (!code) {
      code = generateTagCode(name);
    }
    if (code === GLOBAL_MCP_TAG_CODE || isHiddenEmployeeTag(code)) {
      throw new Error("该标签编码为系统保留");
    }
    if (!TAG_CODE_REGEX.test(code)) {
      throw new Error("标签编码须以字母或数字开头，仅支持字母、数字、_ 与 -（最多 48 位）");
    }
    const dup = this.appDb.db.select().from(mcpTags).where(eq(mcpTags.code, code)).get();
    if (dup) {
      throw new Error("already_exists");
    }
    const now = new Date().toISOString();
    this.appDb.db
      .insert(mcpTags)
      .values({
        code,
        name,
        color: String(input.color ?? "").trim().slice(0, 32),
        kind: "custom",
        roleId: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return this.listTags(true).find((t) => t.code === code)!;
  }

  updateTag(code: string, input: UpdateMcpTagInput): McpTagDto | null {
    this.ensureGlobalTag();
    const existing = this.appDb.db.select().from(mcpTags).where(eq(mcpTags.code, code)).get();
    if (!existing) return null;
    if (existing.kind === "employee") {
      throw new Error("cannot_edit_employee_tag");
    }
    const name = input.name !== undefined ? String(input.name).trim().slice(0, 32) : existing.name;
    if (!name) {
      throw new Error("标签名称不能为空");
    }
    const color =
      input.color !== undefined ? String(input.color).trim().slice(0, 32) : existing.color;
    this.appDb.db
      .update(mcpTags)
      .set({ name, color, updatedAt: new Date().toISOString() })
      .where(eq(mcpTags.code, code))
      .run();
    return this.listTags(true).find((t) => t.code === code) ?? null;
  }

  deleteTag(
    code: string,
    force = false,
  ): { deleted: boolean; usageCount: number; tools: string[] } | null {
    this.ensureGlobalTag();
    const existing = this.appDb.db.select().from(mcpTags).where(eq(mcpTags.code, code)).get();
    if (!existing) return null;
    if (existing.kind === "system" || code === GLOBAL_MCP_TAG_CODE) {
      throw new Error("cannot_delete_system");
    }
    if (existing.kind === "employee" || isHiddenEmployeeTag(code)) {
      throw new Error("cannot_delete_employee");
    }
    const usage = this.computeTagUsage();
    const tools = usage.get(code) ?? [];
    if (tools.length > 0 && !force) {
      return { deleted: false, usageCount: tools.length, tools };
    }
    this.removeTagCodeFromAllTools(code);
    this.appDb.db.delete(mcpTags).where(eq(mcpTags.code, code)).run();
    return { deleted: true, usageCount: tools.length, tools };
  }

  getRoleMcpTools(roleId: number): McpToolRef[] {
    const hiddenCode = getEmployeeHiddenTagCode(roleId);
    const rows = this.appDb.db.select().from(mcpToolConfigs).all();
    const out: McpToolRef[] = [];
    for (const row of rows) {
      if (row.serverSlug === EMPLOYEE_MCP_SERVER_SLUG) continue;
      const tags = parseTagsJson(row.tagsJson);
      if (tags.includes(hiddenCode)) {
        out.push({ serverSlug: row.serverSlug, rawName: row.rawName });
      }
    }
    return out;
  }

  setRoleMcpTools(roleId: number, refs: McpToolRef[]): McpToolRef[] {
    const role = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, roleId)).get();
    if (!role) throw new Error("role_not_found");
    const hiddenCode = this.ensureEmployeeTag(roleId, role.name);
    const desired = new Set<string>();
    for (const ref of refs) {
      if (!ref?.serverSlug || !ref?.rawName) continue;
      if (ref.serverSlug === EMPLOYEE_MCP_SERVER_SLUG) continue;
      desired.add(`${ref.serverSlug}\0${ref.rawName}`);
    }

    const existingRows = this.appDb.db.select().from(mcpToolConfigs).all();
    const existingKeys = new Set<string>();
    for (const row of existingRows) {
      const key = `${row.serverSlug}\0${row.rawName}`;
      existingKeys.add(key);
      const tags = parseTagsJson(row.tagsJson);
      const has = tags.includes(hiddenCode);
      const shouldHave = desired.has(key);
      if (has === shouldHave) continue;
      const next = shouldHave ? [...tags, hiddenCode] : tags.filter((t) => t !== hiddenCode);
      this.appDb.db
        .update(mcpToolConfigs)
        .set({ tagsJson: JSON.stringify(normalizeTags(next)) })
        .where(
          and(
            eq(mcpToolConfigs.serverSlug, row.serverSlug),
            eq(mcpToolConfigs.rawName, row.rawName),
          ),
        )
        .run();
    }

    for (const key of desired) {
      if (existingKeys.has(key)) continue;
      const [serverSlug, rawName] = key.split("\0");
      if (!serverSlug || !rawName) continue;
      this.appDb.db
        .insert(mcpToolConfigs)
        .values({
          serverSlug,
          rawName,
          enabled: true,
          alias: "",
          customDescription: "",
          tagsJson: JSON.stringify([hiddenCode]),
        })
        .run();
    }

    return this.getRoleMcpTools(roleId);
  }

  listEmployeeTools(): EmployeeMcpToolDto[] {
    const rows = this.appDb.db.select().from(employeeMcpTools).all();
    const roleRows = this.appDb.db.select().from(agentRoles).all();
    const roleMap = new Map(roleRows.map((r) => [r.id, r]));
    rows.sort((a, b) => a.id - b.id);
    return rows.map((row) => {
      const role = roleMap.get(row.roleId);
      return {
        id: row.id,
        toolName: row.toolName,
        roleId: row.roleId,
        roleName: role?.name ?? `#${row.roleId}`,
        roleBackend: role?.backend ?? "builtin",
        roleModel: role?.model ?? "",
        ...(role?.icon ? { roleIcon: role.icon } : {}),
        ...(role?.color ? { roleColor: role.color } : {}),
        description: row.description,
        enabled: row.enabled,
        tags: parseTagsJson(row.tagsJson),
        timeoutSeconds: row.timeoutSeconds,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  getEmployeeToolByName(toolName: string): EmployeeMcpToolDto | null {
    const list = this.listEmployeeTools();
    return list.find((t) => t.toolName === toolName) ?? null;
  }

  createEmployeeTool(input: EmployeeMcpToolInput): EmployeeMcpToolDto {
    const toolName = String(input.toolName ?? "").trim();
    if (!TOOL_NAME_REGEX.test(toolName)) {
      throw new Error("工具名须以字母开头，仅支持字母、数字、_ 与 -（最多 64 位）");
    }
    const roleId = Number(input.roleId);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      throw new Error("请选择有效的 AI 员工");
    }
    const role = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, roleId)).get();
    if (!role) {
      throw new Error("role_not_found");
    }
    const dup = this.appDb.db
      .select()
      .from(employeeMcpTools)
      .where(eq(employeeMcpTools.toolName, toolName))
      .get();
    if (dup) {
      throw new Error("already_exists");
    }
    const now = new Date().toISOString();
    const timeoutSeconds = clampEmployeeTimeoutSeconds(input.timeoutSeconds);
    const inserted = this.appDb.db
      .insert(employeeMcpTools)
      .values({
        toolName,
        roleId,
        description: (input.description ?? "").trim(),
        enabled: input.enabled ?? true,
        tagsJson: JSON.stringify(stripHiddenTags(normalizeTags(input.tags))),
        timeoutSeconds,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.listEmployeeTools().find((t) => t.id === inserted.id)!;
  }

  updateEmployeeTool(id: number, input: EmployeeMcpToolInput): EmployeeMcpToolDto | null {
    const existing = this.appDb.db
      .select()
      .from(employeeMcpTools)
      .where(eq(employeeMcpTools.id, id))
      .get();
    if (!existing) return null;

    const toolName = input.toolName !== undefined ? input.toolName.trim() : existing.toolName;
    if (!TOOL_NAME_REGEX.test(toolName)) {
      throw new Error("工具名须以字母开头，仅支持字母、数字、_ 与 -（最多 64 位）");
    }
    if (toolName !== existing.toolName) {
      const dup = this.appDb.db
        .select()
        .from(employeeMcpTools)
        .where(eq(employeeMcpTools.toolName, toolName))
        .get();
      if (dup && dup.id !== id) {
        throw new Error("already_exists");
      }
    }

    const roleId = input.roleId !== undefined ? Number(input.roleId) : existing.roleId;
    if (!Number.isInteger(roleId) || roleId <= 0) {
      throw new Error("请选择有效的 AI 员工");
    }
    const role = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, roleId)).get();
    if (!role) {
      throw new Error("role_not_found");
    }

    const timeoutSeconds =
      input.timeoutSeconds !== undefined
        ? clampEmployeeTimeoutSeconds(input.timeoutSeconds, existing.timeoutSeconds)
        : existing.timeoutSeconds;

    this.appDb.db
      .update(employeeMcpTools)
      .set({
        toolName,
        roleId,
        description: input.description !== undefined ? input.description.trim() : existing.description,
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled,
        tagsJson:
          input.tags !== undefined
            ? JSON.stringify(stripHiddenTags(normalizeTags(input.tags)))
            : existing.tagsJson,
        timeoutSeconds,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(employeeMcpTools.id, id))
      .run();

    return this.listEmployeeTools().find((t) => t.id === id) ?? null;
  }

  deleteEmployeeTool(id: number): boolean {
    const res = this.appDb.db
      .delete(employeeMcpTools)
      .where(eq(employeeMcpTools.id, id))
      .returning()
      .all();
    return res.length > 0;
  }

  getEnabledTools(opts?: {
    allowedServerSlugs?: string[];
    allowedTags?: string[];
    requireExplicitTags?: boolean;
    excludeEmployeeTools?: boolean;
  }): EnabledMcpTool[] {
    if (opts?.requireExplicitTags && (!opts.allowedTags || opts.allowedTags.length === 0)) {
      return [];
    }
    const allowedServers =
      opts?.allowedServerSlugs && opts.allowedServerSlugs.length > 0
        ? new Set(opts.allowedServerSlugs)
        : null;
    const allowedTagSet =
      opts?.allowedTags && opts.allowedTags.length > 0
        ? new Set(normalizeTags(opts.allowedTags))
        : null;
    // Read raw tags directly from DB so hidden employee tags are matched accurately
    const cfgRows = this.appDb.db.select().from(mcpToolConfigs).all();
    const rawCfgTagsMap = new Map<string, string[]>();
    for (const row of cfgRows) {
      rawCfgTagsMap.set(`${row.serverSlug}\0${row.rawName}`, parseTagsJson(row.tagsJson));
    }
    const servers = this.listServers();
    const out: EnabledMcpTool[] = [];
    for (const srv of servers) {
      if (!srv.enabled) continue;
      if (opts?.excludeEmployeeTools && srv.slug === EMPLOYEE_MCP_SERVER_SLUG) continue;
      if (allowedServers && !allowedServers.has(srv.slug)) continue;
      for (const tool of srv.tools) {
        if (!tool.enabled) continue;
        const matchTags =
          srv.slug === EMPLOYEE_MCP_SERVER_SLUG
            ? tool.tags ?? []
            : rawCfgTagsMap.get(`${srv.slug}\0${tool.rawName}`) ?? tool.tags ?? [];
        if (allowedTagSet && !matchTags.some((tag) => allowedTagSet.has(tag))) continue;
        out.push({
          serverSlug: srv.slug,
          kind: srv.kind === "builtin" ? "builtin" : "external",
          rawName: tool.rawName,
          exposedName: tool.name || tool.rawName,
          description: tool.description || "",
          tags: stripHiddenTags(matchTags),
          inputSchema: (tool.inputSchema as Record<string, unknown>) ?? {
            type: "object",
            properties: {},
          },
        });
      }
    }
    return out;
  }

  async callTool(
    exposedName: string,
    args: Record<string, unknown>,
    context?: McpCallContext,
  ): Promise<unknown> {
    const hasSessionContext = Boolean(context?.sessionId && context?.projectId);
    const filterOpts = hasSessionContext
      ? {
          allowedTags: this.resolveEffectiveTags(context?.mcpTags, Boolean(context?.isEmployeeChild)),
          requireExplicitTags: Boolean(context?.isEmployeeChild),
          excludeEmployeeTools: Boolean(context?.isEmployeeChild),
        }
      : {
          excludeEmployeeTools: true,
        };
    const enabled = this.getEnabledTools(filterOpts);
    const target = enabled.find((t) => t.exposedName === exposedName || t.rawName === exposedName);
    if (!target) {
      throw new Error(`MCP tool not found, disabled, or not allowed in current session: ${exposedName}`);
    }

    if (target.serverSlug === EMPLOYEE_MCP_SERVER_SLUG) {
      if (!hasSessionContext || !context?.sessionId || !context?.projectId) {
        throw new Error("Employee MCP tools require an active parent session context");
      }
      if (context.isEmployeeChild) {
        throw new Error("Employee child sessions are strictly forbidden from calling employee MCP tools");
      }
      if (!this.employeeExecutor) {
        throw new Error("Employee MCP tool executor is not configured");
      }
      const empTool = this.getEmployeeToolByName(target.rawName);
      if (!empTool || !empTool.enabled) {
        throw new Error(`Employee MCP tool unavailable: ${target.rawName}`);
      }
      return await this.employeeExecutor(empTool, args ?? {}, context);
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
    const headers = this.decryptKvMap(row.headersEnc, true, "请求头");
    const timeoutMs = (row.timeoutSeconds || 30) * 1000;
    const { sessionId } = await this.openHttpMcpSession(row.url, headers, timeoutMs);
    return await this.sendHttpMcpRequest(
      row.url,
      headers,
      sessionId,
      {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name: target.rawName, arguments: args ?? {} },
      },
      timeoutMs,
    );
  }

  private decryptKvMap(enc: string, strict = false, label = "密钥"): Record<string, string> {
    if (!enc) return {};
    try {
      const parsed = JSON.parse(this.cipher.decrypt(enc));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      if (strict) {
        throw new Error(`已保存的${label}解密失败，请重新填写并保存`);
      }
      return {};
    }
  }

  private mergeHeaders(
    base: Record<string, string>,
    override?: Record<string, string>,
  ): Record<string, string> {
    const out: Record<string, string> = { ...base };
    if (!override) return out;
    for (const [key, value] of Object.entries(override)) {
      const lower = key.toLowerCase();
      for (const existingKey of Object.keys(out)) {
        if (existingKey.toLowerCase() === lower && existingKey !== key) {
          delete out[existingKey];
        }
      }
      out[key] = value;
    }
    return out;
  }

  private async parseMcpHttpResponse(
    res: Response,
  ): Promise<{ result?: unknown; error?: { code?: number; message?: string } }> {
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const rawText = await res.text();
    if (!res.ok) {
      const detail = rawText.trim().slice(0, 300);
      throw new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
    }
    if (!rawText.trim()) return {};

    if (contentType.includes("text/event-stream")) {
      const blocks = rawText.split(/\r?\n\r?\n/);
      let matched: { result?: unknown; error?: { code?: number; message?: string } } | null = null;
      for (const block of blocks) {
        const dataLines = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (dataLines.length === 0) continue;
        const payloadText = dataLines.join("\n").trim();
        if (!payloadText || payloadText === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payloadText) as {
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          if (parsed && typeof parsed === "object" && ("result" in parsed || "error" in parsed)) {
            matched = parsed;
          }
        } catch {
          // ignore non-JSON SSE chunks
        }
      }
      if (!matched) {
        throw new Error("MCP SSE 响应中未包含有效的 JSON-RPC 结果");
      }
      return matched;
    }

    try {
      return JSON.parse(rawText) as {
        result?: unknown;
        error?: { code?: number; message?: string };
      };
    } catch {
      throw new Error(`MCP 响应不是有效的 JSON: ${rawText.trim().slice(0, 200)}`);
    }
  }

  private async openHttpMcpSession(
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<{ sessionId?: string }> {
    const res = await fetch(url, {
      method: "POST",
      headers: this.mergeHeaders(
        {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        headers,
      ),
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
      signal: AbortSignal.timeout(timeoutMs),
    });
    const sessionId = res.headers.get("mcp-session-id") ?? undefined;
    const initData = await this.parseMcpHttpResponse(res);
    if (initData.error) {
      throw new Error(initData.error.message || "MCP initialize failed");
    }

    // Best-effort initialized notification required by stateful Streamable HTTP servers
    try {
      await fetch(url, {
        method: "POST",
        headers: this.mergeHeaders(
          {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
          },
          headers,
        ),
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
        signal: AbortSignal.timeout(Math.min(timeoutMs, 5000)),
      });
    } catch {
      // ignore notification failure on stateless servers
    }

    return { sessionId };
  }

  private async sendHttpMcpRequest(
    url: string,
    headers: Record<string, string>,
    sessionId: string | undefined,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const res = await fetch(url, {
      method: "POST",
      headers: this.mergeHeaders(
        {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
        },
        headers,
      ),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await this.parseMcpHttpResponse(res);
    if (data.error) {
      throw new Error(data.error.message || "External MCP tool call error");
    }
    return data.result;
  }

  getAcpMcpServers(
    baseUrl: string,
    scope?: Omit<McpSessionScope, "mode">,
  ): AcpMcpServerSpec[] {
    const cfg = this.getGatewayAuthConfig();
    if (!cfg.enabled || !cfg.token) return [];
    const cleanBase = baseUrl.replace(/\/+$/, "");

    if (scope) {
      const effectiveTags = this.resolveEffectiveTags(scope.mcpTags, Boolean(scope.isEmployeeChild));
      if (effectiveTags.length === 0) return [];
      const tools = this.getEnabledTools({
        allowedTags: effectiveTags,
        requireExplicitTags: Boolean(scope.isEmployeeChild),
        excludeEmployeeTools: Boolean(scope.isEmployeeChild),
      });
      if (tools.length === 0) return [];
      const scopedToken = this.createScopedToken({
        ...scope,
        mcpTags: effectiveTags,
      });
      return [
        {
          type: "http",
          name: "dev-platform",
          url: `${cleanBase}/mcp`,
          headers: [{ name: "Authorization", value: `Bearer ${scopedToken}` }],
        },
      ];
    }

    const tools = this.getEnabledTools({ excludeEmployeeTools: true });
    if (tools.length === 0) return [];
    return [
      {
        type: "http",
        name: "dev-platform",
        url: `${cleanBase}/mcp`,
        headers: [{ name: "Authorization", value: `Bearer ${cfg.token}` }],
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
      ? this.cipher.encrypt(
          JSON.stringify({
            ...this.decryptKvMap(existing.envEnc, false, "环境变量"),
            ...input.env,
          }),
        )
      : existing.envEnc;
    const headersEnc = input.headers
      ? this.cipher.encrypt(
          JSON.stringify(
            this.mergeHeaders(
              this.decryptKvMap(existing.headersEnc, false, "请求头"),
              input.headers,
            ),
          ),
        )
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
      let savedHeaders: Record<string, string> = {};
      if (input.serverId && Number.isInteger(input.serverId) && input.serverId > 0) {
        const existing = this.appDb.db
          .select()
          .from(mcpServers)
          .where(eq(mcpServers.id, input.serverId))
          .get();
        if (existing?.headersEnc) {
          savedHeaders = this.decryptKvMap(existing.headersEnc, true, "请求头");
        }
      }
      const headers = this.mergeHeaders(savedHeaders, input.headers);
      const timeoutMs = (input.timeoutSeconds ?? 15) * 1000;
      const { sessionId } = await this.openHttpMcpSession(input.url, headers, timeoutMs);
      const listResult = (await this.sendHttpMcpRequest(
        input.url,
        headers,
        sessionId,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        },
        timeoutMs,
      )) as {
        tools?: Array<{
          name?: string;
          description?: string;
          inputSchema?: unknown;
          annotations?: { readOnlyHint?: boolean };
        }>;
      } | null;

      const tools: McpToolSummary[] = Array.isArray(listResult?.tools)
        ? listResult.tools
            .filter((t): t is NonNullable<typeof t> & { name: string } => Boolean(t?.name))
            .map((t) => ({
              name: t.name,
              rawName: t.name,
              description: t.description ?? "",
              rawDescription: t.description ?? "",
              tags: [],
              inputSchema: t.inputSchema,
              readOnly: Boolean(t.annotations?.readOnlyHint),
              enabled: true,
              serverSlug: input.slug || "",
              kind: "external",
            }))
        : [];

      return { ok: true, tools };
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
    let toolsJson = existing.toolsJson;
    try {
      let args: string[] = [];
      try {
        args = JSON.parse(existing.argsJson);
      } catch {
        args = [];
      }
      const res = await this.testServer({
        serverId: existing.id,
        slug: existing.slug,
        name: existing.name,
        transport: (existing.transport as "stdio" | "http") || "stdio",
        enabled: existing.enabled,
        command: existing.command,
        args,
        cwd: existing.cwd,
        url: existing.url,
        timeoutSeconds: existing.timeoutSeconds,
        headers: this.decryptKvMap(existing.headersEnc, true, "请求头"),
        env: this.decryptKvMap(existing.envEnc, false, "环境变量"),
      });
      if (existing.transport === "http") {
        toolsJson = JSON.stringify(
          res.tools.map((t) => ({
            name: t.rawName,
            description: t.rawDescription ?? t.description ?? "",
            inputSchema: t.inputSchema,
            readOnly: t.readOnly,
          })),
        );
      }
    } catch (err) {
      status = "error";
      lastError = err instanceof Error ? err.message : String(err);
    }

    const updated = this.appDb.db
      .update(mcpServers)
      .set({ status, lastError, toolsJson, updatedAt: now })
      .where(eq(mcpServers.id, id))
      .returning()
      .get();
    return this.toDto(updated);
  }

  updateToolConfig(
    slug: string,
    input: {
      rawName: string;
      enabled?: boolean;
      alias?: string;
      description?: string;
      tags?: string[];
    },
  ): McpServerDto | null {
    if (slug === EMPLOYEE_MCP_SERVER_SLUG) {
      const emp = this.getEmployeeToolByName(input.rawName);
      if (!emp) return null;
      const serverEnabled = this.getBuiltinEnabledMap()[EMPLOYEE_MCP_SERVER_SLUG] !== false;
      if (!serverEnabled && input.enabled === true) {
        throw new Error("所属能力已停用，请先启用该能力后再开启工具");
      }
      this.updateEmployeeTool(emp.id, {
        ...(input.alias?.trim() ? { toolName: input.alias.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
      });
      return this.listServers().find((s) => s.slug === EMPLOYEE_MCP_SERVER_SLUG) ?? null;
    }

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
      const existingTags = parseTagsJson(existing.tagsJson);
      const nextTags =
        input.tags !== undefined
          ? normalizeTags([...stripHiddenTags(input.tags), ...keepHiddenTags(existingTags)])
          : existingTags;
      this.appDb.db
        .update(mcpToolConfigs)
        .set({
          enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
          alias: input.alias !== undefined ? input.alias : existing.alias,
          customDescription:
            input.description !== undefined ? input.description : existing.customDescription,
          tagsJson: JSON.stringify(nextTags),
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
          tagsJson: JSON.stringify(stripHiddenTags(normalizeTags(input.tags))),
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
        tags: stripHiddenTags(parseTagsJson(ov?.tagsJson)),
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
