import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const appConfigs = sqliteTable("app_configs", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const modelServices = sqliteTable("model_services", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  apiKeyEnc: text("api_key_enc").notNull().default(""),
  secretRef: text("secret_ref").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const models = sqliteTable("models", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  serviceId: integer("service_id")
    .notNull()
    .references(() => modelServices.id, { onDelete: "cascade" }),
  modelId: text("model_id").notNull(),
  name: text("name").notNull(),
  modelType: text("model_type").notNull().default("llm"),
  supportsText: integer("supports_text", { mode: "boolean" }).notNull().default(true),
  supportsImage: integer("supports_image", { mode: "boolean" }).notNull().default(false),
  supportsTools: integer("supports_tools", { mode: "boolean" }).notNull().default(true),
  contextTokens: integer("context_tokens").notNull().default(128000),
  outputTokens: integer("output_tokens").notNull().default(8192),
  dimensions: integer("dimensions").notNull().default(0),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const agentConfigs = sqliteTable("agent_configs", {
  backend: text("backend").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  path: text("path").notNull().default(""),
  mode: text("mode").notNull().default(""),
  idleTimeoutMinutes: integer("idle_timeout_minutes").notNull().default(30),
  permissionMode: text("permission_mode").notNull().default("default"),
  historyMode: text("history_mode").notNull().default("auto"),
  subagentModelsJson: text("subagent_models_json").notNull().default("{}"),
  updatedAt: text("updated_at").notNull(),
});

export const agentModels = sqliteTable(
  "agent_models",
  {
    backend: text("backend").notNull(),
    modelId: text("model_id").notNull(),
    name: text("name").notNull(),
    provider: text("provider").notNull().default(""),
    variantsJson: text("variants_json").notNull().default("[]"),
    contextLimit: integer("context_limit"),
    supportsImages: integer("supports_images", { mode: "boolean" }).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.backend, t.modelId] })],
);

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  path: text("path").notNull().unique(),
  isGit: integer("is_git", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const worktrees = sqliteTable("worktrees", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  branch: text("branch").notNull(),
  baseBranch: text("base_branch").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("agent"),
  backend: text("backend").notNull(),
  instanceId: text("instance_id").notNull().default(""),
  nativeSessionId: text("native_session_id").notNull().default(""),
  worktreeId: integer("worktree_id").notNull().default(0),
  title: text("title").notNull().default(""),
  model: text("model").notNull().default(""),
  source: text("source").notNull().default(""),
  permissionMode: text("permission_mode").notNull().default("default"),
  executionMode: text("execution_mode").notNull().default("build"),
  status: text("status").notNull().default("active"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const sessionEvents = sqliteTable("session_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  type: text("type").notNull(),
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at").notNull(),
});

export const chatGroups = sqliteTable("chat_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  defaultModelId: integer("default_model_id"),
  promptId: integer("prompt_id"),
  systemPrompt: text("system_prompt").notNull().default(""),
  icon: text("icon").notNull().default(""),
  showInFloat: integer("show_in_float", { mode: "boolean" }).notNull().default(false),
  enablePlatformTools: integer("enable_platform_tools", { mode: "boolean" }).notNull().default(false),
  maxToolSteps: integer("max_tool_steps").notNull().default(12),
  enableMcp: integer("enable_mcp", { mode: "boolean" }).notNull().default(false),
  enabledMcpServersJson: text("enabled_mcp_servers_json").notNull().default("[]"),
  systemKey: text("system_key").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const chats = sqliteTable("chats", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id"),
  promptId: integer("prompt_id"),
  title: text("title").notNull().default("新对话"),
  modelId: integer("model_id").notNull().default(0),
  modelName: text("model_name").notNull().default(""),
  source: text("source").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  chatId: integer("chat_id")
    .notNull()
    .references(() => chats.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  text: text("text").notNull().default(""),
  reasoning: text("reasoning").notNull().default(""),
  imagesJson: text("images_json").notNull().default("[]"),
  status: text("status").notNull().default("complete"),
  modelId: integer("model_id"),
  modelName: text("model_name").notNull().default(""),
  usageJson: text("usage_json").notNull().default(""),
  errorCode: text("error_code").notNull().default(""),
  error: text("error").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const mcpServers = sqliteTable("mcp_servers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull().default("external"),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  transport: text("transport").notNull().default("stdio"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  command: text("command").notNull().default(""),
  argsJson: text("args_json").notNull().default("[]"),
  cwd: text("cwd").notNull().default(""),
  url: text("url").notNull().default(""),
  timeoutSeconds: integer("timeout_seconds").notNull().default(30),
  envEnc: text("env_enc").notNull().default(""),
  headersEnc: text("headers_enc").notNull().default(""),
  status: text("status").notNull().default("disconnected"),
  lastError: text("last_error").notNull().default(""),
  toolsJson: text("tools_json").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const mcpToolConfigs = sqliteTable(
  "mcp_tool_configs",
  {
    serverSlug: text("server_slug").notNull(),
    rawName: text("raw_name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    alias: text("alias").notNull().default(""),
    customDescription: text("custom_description").notNull().default(""),
  },
  (t) => [primaryKey({ columns: [t.serverSlug, t.rawName] })],
);

export const prompts = sqliteTable("prompts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  type: text("type").notNull().default("role"),
  description: text("description").notNull().default(""),
  content: text("content").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const coderPlugins = sqliteTable("coder_plugins", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  hooksJson: text("hooks_json").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
