import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAppDb, type AppDb } from "./db/index.ts";
import { fileResponse, getRuntimeName, getRuntimeVersion } from "./infra/runtime.ts";
import { resolveSafeProjectPath } from "./infra/fs-guard.ts";
import { InteractionCoordinator } from "./engines/elicitation.ts";
import { PiEngine } from "./engines/pi/engine.ts";
import { compressMiddleware } from "./infra/compress.ts";
import { SecretCipher } from "./infra/crypto.ts";
import { createAgentBackendsRoutes, createAgentsRoutes } from "./modules/agents/routes.ts";
import { AgentRegistryService } from "./modules/agents/service.ts";
import { createAuthMiddleware, createAuthRoutes } from "./modules/auth/routes.ts";
import { AuthService } from "./modules/auth/service.ts";
import { createChatGroupRoutes, createChatRoutes } from "./modules/chat/routes.ts";
import { PureChatService } from "./modules/chat/service.ts";
import { UnifiedEventBus } from "./modules/events/bus.ts";
import { createEventBusRoutes } from "./modules/events/routes.ts";
import { createBotRoutes } from "./modules/bot/routes.ts";
import { BotService } from "./modules/bot/service.ts";
import { createKnowledgeRoutes } from "./modules/knowledge/routes.ts";
import { KnowledgeService } from "./modules/knowledge/service.ts";
import { createMcpGatewayRoutes } from "./modules/mcp/gateway.ts";
import { createMcpRoutes } from "./modules/mcp/routes.ts";
import { createMemoryRoutes, createMemorySettingsRoutes } from "./modules/memory/routes.ts";
import { MemoryService } from "./modules/memory/service.ts";
import { createRoleRoutes } from "./modules/roles/routes.ts";
import { RoleService } from "./modules/roles/service.ts";
import { FlowEngine } from "./modules/groups/flow-engine.ts";
import { createGroupRoutes } from "./modules/groups/routes.ts";
import { GroupService } from "./modules/groups/service.ts";
import { createTaskRoutes } from "./modules/tasks/routes.ts";
import { TaskService } from "./modules/tasks/service.ts";
import { McpService } from "./modules/mcp/service.ts";
import { createModelRoutes, createModelServiceRoutes } from "./modules/models/routes.ts";
import { ModelConfigService } from "./modules/models/service.ts";
import { createFsRoutes, createProjectRoutes } from "./modules/projects/routes.ts";
import { ProjectService } from "./modules/projects/service.ts";
import { createPromptsRoutes } from "./modules/prompts/routes.ts";
import {
  createGlobalSessionsRoutes,
  createProjectSessionsRoutes,
} from "./modules/sessions/routes.ts";
import { CodingSessionService } from "./modules/sessions/service.ts";
import { createSettingsRoutes } from "./modules/settings/routes.ts";
import { createSkillsRoutes } from "./modules/skills/routes.ts";
import { SkillsService } from "./modules/skills/service.ts";

export interface CreateAppOptions {
  dataDir: string;
  adminPassword?: string;
  masterKeyHex?: string;
  webDistDir?: string;
  fetcher?: typeof fetch;
  customStreamFn?: StreamFn;
  homeDir?: string;
}

export interface AppRuntime {
  app: Hono;
  appDb: AppDb;
  auth: AuthService;
  models: ModelConfigService;
  agents: AgentRegistryService;
  projects: ProjectService;
  sessions: CodingSessionService;
  chats: PureChatService;
  mcp: McpService;
  knowledge: KnowledgeService;
  skills: SkillsService;
  memory: MemoryService;
  roles: RoleService;
  groups: GroupService;
  flow: FlowEngine;
  tasks: TaskService;
  bot: BotService;
  bus: UnifiedEventBus;
  interactions: InteractionCoordinator;
  close: () => void;
}

export function createApp(options: CreateAppOptions): AppRuntime {
  const appDb = createAppDb(options.dataDir);
  const cipher = SecretCipher.loadOrCreate(options.dataDir, options.masterKeyHex ?? process.env.MASTER_KEY);
  const auth = new AuthService(appDb, options.adminPassword);
  const bus = new UnifiedEventBus();
  const interactions = new InteractionCoordinator();

  const models = new ModelConfigService(appDb, cipher);
  const agents = new AgentRegistryService(appDb, models);
  const projects = new ProjectService(appDb);
  const mcp = new McpService(appDb, cipher);

  const knowledge = new KnowledgeService(appDb, projects, options.dataDir, "builtin");
  const skills = new SkillsService(options.homeDir, projects, "builtin");
  const memory = new MemoryService(appDb, models, projects, options.fetcher);
  const roles = new RoleService(appDb);
  roles.setMcpHooks({
    ensureEmployeeTag: (roleId, roleName) => mcp.ensureEmployeeTag(roleId, roleName),
    removeEmployeeTag: (roleId) => mcp.removeEmployeeTag(roleId),
  });

  // Register platform built-in MCP providers (knowledge + memory) into unified MCP gateway
  mcp.registerPlatformProvider(knowledge.buildMcpProvider());
  mcp.registerPlatformProvider(memory.buildMcpProvider());

  const piEngine = new PiEngine({
    dataDir: options.dataDir,
    appDb,
    modelConfig: models,
    mcp,
    blobs: appDb.blobs,
    fetcher: options.fetcher,
    customStreamFn: options.customStreamFn,
    homeDir: options.homeDir,
  });

  const sessions = new CodingSessionService(appDb, projects, agents, piEngine, interactions, bus, mcp);
  const chats = new PureChatService(appDb, models, piEngine, bus, memory);
  sessions.setSessionTitleGenerator((rawMessage) => chats.generateSessionTitle(rawMessage));
  const flow = new FlowEngine(appDb, models, sessions, bus, options.fetcher);
  flow.reconcileOrphans();
  const groups = new GroupService(appDb, flow, sessions);
  const tasks = new TaskService(appDb, sessions, bus);
  tasks.reconcileOrphans();
  const bot = new BotService(appDb, cipher, chats, sessions, bus);
  tasks.startScheduler();

  const app = new Hono();

  app.use("*", compressMiddleware());

  app.use(
    "/api/*",
    cors({
      origin: (origin, c) => {
        if (!origin) return "";
        try {
          const parsed = new URL(origin);
          const host = c.req.header("host");
          if (host && parsed.host === host) {
            return origin;
          }
        } catch {
          return "";
        }
        return "";
      },
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-CSRF-Token"],
      credentials: true,
    }),
  );

  app.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      runtime: getRuntimeName(),
      bunVersion: getRuntimeVersion(),
      timestamp: new Date().toISOString(),
    });
  });

  // Auth middleware protects all /api/* except public auth/health/preview endpoints
  app.use("/api/*", createAuthMiddleware(auth));

  app.route("/api/auth", createAuthRoutes(auth));
  app.route("/api/events", createEventBusRoutes(bus));
  app.route("/api/model-services", createModelServiceRoutes(models));
  app.route("/api/models", createModelRoutes(models));
  app.route("/api/settings", createSettingsRoutes(appDb, chats));
  app.route("/api/agents", createAgentsRoutes(agents));
  app.route("/api/agent-backends", createAgentBackendsRoutes(agents));
  app.route("/api/fs", createFsRoutes(projects));
  app.route("/api/projects", createProjectRoutes(projects));
  app.route("/api/projects", createProjectSessionsRoutes(sessions, projects));
  app.route("/api/sessions", createGlobalSessionsRoutes(sessions));
  app.route("/api/chats", createChatRoutes(chats, piEngine));
  app.route("/api/chat-groups", createChatGroupRoutes(chats));
  app.route("/mcp", createMcpGatewayRoutes(mcp));
  app.route("/api/mcp", createMcpRoutes(mcp));
  app.route("/api/prompts", createPromptsRoutes(appDb));
  app.route("/api/knowledge", createKnowledgeRoutes(knowledge));
  app.route("/api/skills", createSkillsRoutes(skills));
  app.route("/api/memories", createMemoryRoutes(memory));
  app.route("/api/settings/memory", createMemorySettingsRoutes(memory));
  app.route("/api/roles", createRoleRoutes(roles));
  app.route("/api/groups", createGroupRoutes(groups));
  app.route("/api/tasks", createTaskRoutes(tasks));
  app.route("/api/bot", createBotRoutes(bot));

  // Static frontend assets + SPA fallback
  const distRoot = options.webDistDir ? resolve(options.webDistDir) : "";
  if (distRoot && existsSync(join(distRoot, "index.html"))) {
    app.get("*", (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith("/api/")) {
        return c.json({ code: "not_found", detail: "API endpoint not found" }, 404);
      }
      const cleanRel = reqPath.replace(/^\/+/, "");
      if (cleanRel) {
        try {
          const candidate = resolveSafeProjectPath(distRoot, cleanRel);
          if (existsSync(candidate) && !statSync(candidate).isDirectory()) {
            return fileResponse(candidate);
          }
        } catch {
          return c.json({ code: "forbidden", detail: "Forbidden" }, 403);
        }
      }
      return fileResponse(join(distRoot, "index.html"), "text/html; charset=utf-8");
    });
  } else {
    app.get("/", (c) => {
      return c.html(
        `<!doctype html><html><body style="font-family:sans-serif;padding:32px;max-width:640px;margin:auto">
          <h2>dev_platform 后端服务已启动</h2>
          <p>未找到前端静态产物目录 (<code>web/dist/index.html</code>)。</p>
          <p>请通过 <code>--web-dist=/path/to/web/dist</code> 或环境变量 <code>WEB_DIST_DIR</code> 指定，或在发布包目录中运行。</p>
        </body></html>`,
      );
    });
  }

  return {
    app,
    appDb,
    auth,
    models,
    agents,
    projects,
    sessions,
    chats,
    mcp,
    knowledge,
    skills,
    memory,
    roles,
    groups,
    flow,
    tasks,
    bot,
    bus,
    interactions,
    close: () => {
      tasks.stopScheduler();
      flow.close();
      sessions.close();
      void bot.stopAll();
      appDb.close();
    },
  };
}
