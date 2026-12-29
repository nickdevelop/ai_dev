import { blob, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
  reasoning: integer("reasoning", { mode: "boolean" }).notNull().default(false),
  defaultThinkingLevel: text("default_thinking_level").notNull().default(""),
  api: text("api").notNull().default(""),
  thinkingLevelMapJson: text("thinking_level_map_json").notNull().default("{}"),
  compatJson: text("compat_json").notNull().default("{}"),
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
  isSystem: integer("is_system", { mode: "boolean" }).notNull().default(false),
  systemKey: text("system_key").notNull().default(""),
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
  thinkingLevel: text("thinking_level").notNull().default(""),
  source: text("source").notNull().default(""),
  permissionMode: text("permission_mode").notNull().default("default"),
  executionMode: text("execution_mode").notNull().default("build"),
  status: text("status").notNull().default("active"),
  parentSessionId: text("parent_session_id").notNull().default(""),
  sessionKind: text("session_kind").notNull().default("normal"),
  createdByTool: text("created_by_tool").notNull().default(""),
  roleId: integer("role_id").notNull().default(0),
  mcpTagsJson: text("mcp_tags_json").notNull().default("[]"),
  usageSnapshotJson: text("usage_snapshot_json").notNull().default(""),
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
  turnId: text("turn_id").notNull().default(""),
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at").notNull(),
});

export const sessionTurns = sqliteTable("session_turns", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  userEventSeq: integer("user_event_seq").notNull().default(0),
  status: text("status").notNull().default("running"),
  workspaceKey: text("workspace_key").notNull().default(""),
  beforeTree: text("before_tree").notNull().default(""),
  afterTree: text("after_tree").notNull().default(""),
  totalFiles: integer("total_files").notNull().default(0),
  totalAdditions: integer("total_additions").notNull().default(0),
  totalDeletions: integer("total_deletions").notNull().default(0),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
});

export const sessionTurnFiles = sqliteTable("session_turn_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  turnId: text("turn_id")
    .notNull()
    .references(() => sessionTurns.id, { onDelete: "cascade" }),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  oldPath: text("old_path"),
  status: text("status").notNull(),
  additions: integer("additions").notNull().default(0),
  deletions: integer("deletions").notNull().default(0),
  isBinary: integer("is_binary").notNull().default(0),
  touchedInTurn: integer("touched_in_turn").notNull().default(0),
});

export const piSessionEntries = sqliteTable("pi_session_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  entryType: text("entry_type").notNull(),
  entryId: text("entry_id").notNull().default(""),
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
  thinkingLevel: text("thinking_level").notNull().default(""),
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
  thinkingLevel: text("thinking_level").notNull().default(""),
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
    tagsJson: text("tags_json").notNull().default("[]"),
  },
  (t) => [primaryKey({ columns: [t.serverSlug, t.rawName] })],
);

export const mcpTags = sqliteTable("mcp_tags", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  color: text("color").notNull().default(""),
  kind: text("kind").notNull().default("custom"), // system | custom | employee
  roleId: integer("role_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const employeeMcpTools = sqliteTable("employee_mcp_tools", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  toolName: text("tool_name").notNull().unique(),
  roleId: integer("role_id")
    .notNull()
    .references(() => agentRoles.id, { onDelete: "cascade" }),
  description: text("description").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  tagsJson: text("tags_json").notNull().default("[]"),
  timeoutSeconds: integer("timeout_seconds").notNull().default(900),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const prompts = sqliteTable("prompts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  type: text("type").notNull().default("role"),
  description: text("description").notNull().default(""),
  content: text("content").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const knowledgeBases = sqliteTable("knowledge_bases", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  isInbox: integer("is_inbox", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const memories = sqliteTable("memories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scope: text("scope").notNull().default("global"),
  projectId: integer("project_id").notNull().default(0),
  category: text("category").notNull().default("fact"),
  title: text("title").notNull(),
  content: text("content").notNull(),
  tagsJson: text("tags_json").notNull().default("[]"),
  importance: integer("importance").notNull().default(3),
  source: text("source").notNull().default("manual"),
  sourceSessionId: text("source_session_id").notNull().default(""),
  dedupKey: text("dedup_key").notNull().default(""),
  embeddingBlob: blob("embedding_blob", { mode: "buffer" }),
  embeddingModel: text("embedding_model").notNull().default(""),
  embeddingDim: integer("embedding_dim").notNull().default(0),
  hitCount: integer("hit_count").notNull().default(0),
  lastUsedAt: text("last_used_at").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const agentRoles = sqliteTable("agent_roles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  backend: text("backend").notNull().default("builtin"),
  model: text("model").notNull().default(""),
  promptId: integer("prompt_id").notNull().default(0),
  systemPrompt: text("system_prompt").notNull().default(""),
  icon: text("icon").notNull().default(""),
  color: text("color").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const agentGroups = sqliteTable("agent_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  orchestratorModel: text("orchestrator_model").notNull().default(""),
  orchestratorPrompt: text("orchestrator_prompt").notNull().default(""),
  icon: text("icon").notNull().default(""),
  color: text("color").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const groupMembers = sqliteTable("group_members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => agentGroups.id, { onDelete: "cascade" }),
  roleId: integer("role_id")
    .notNull()
    .references(() => agentRoles.id, { onDelete: "cascade" }),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

export const groupTasks = sqliteTable("group_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id")
    .notNull()
    .references(() => agentGroups.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  projectId: integer("project_id").notNull(),
  worktreeId: integer("worktree_id").notNull().default(0),
  prompt: text("prompt").notNull().default(""),
  scheduleType: text("schedule_type").notNull().default("manual"),
  scheduledAt: text("scheduled_at").notNull().default(""),
  cronExpr: text("cron_expr").notNull().default(""),
  scheduleEnabled: integer("schedule_enabled", { mode: "boolean" }).notNull().default(false),
  lastRunAt: text("last_run_at").notNull().default(""),
  nextRunAt: text("next_run_at").notNull().default(""),
  lastRunStatus: text("last_run_status").notNull().default("idle"),
  status: text("status").notNull().default("active"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const flowRuns = sqliteTable("flow_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id").notNull(),
  groupId: integer("group_id").notNull().default(0),
  projectId: integer("project_id").notNull(),
  worktreeId: integer("worktree_id").notNull().default(0),
  status: text("status").notNull().default("running"),
  currentStep: integer("current_step").notNull().default(0),
  maxSteps: integer("max_steps").notNull().default(20),
  orchestratorModel: text("orchestrator_model").notNull().default(""),
  triggerType: text("trigger_type").notNull().default("manual"),
  prompt: text("prompt").notNull().default(""),
  error: text("error").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  finishedAt: text("finished_at").notNull().default(""),
});

export const flowMessages = sqliteTable("flow_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: integer("run_id")
    .notNull()
    .references(() => flowRuns.id, { onDelete: "cascade" }),
  senderType: text("sender_type").notNull(),
  senderName: text("sender_name").notNull().default(""),
  roleId: integer("role_id").notNull().default(0),
  targetRoleId: integer("target_role_id").notNull().default(0),
  content: text("content").notNull().default(""),
  reasoning: text("reasoning").notNull().default(""),
  sessionId: text("session_id").notNull().default(""),
  status: text("status").notNull().default("complete"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  taskType: text("task_type").notNull().default("standard"),
  projectId: integer("project_id").notNull(),
  worktreeId: integer("worktree_id").notNull().default(0),
  backend: text("backend").notNull().default("builtin"),
  model: text("model").notNull().default(""),
  promptTemplate: text("prompt_template").notNull().default(""),
  scheduleType: text("schedule_type").notNull().default("manual"),
  scheduledAt: text("scheduled_at").notNull().default(""),
  cronExpr: text("cron_expr").notNull().default(""),
  scheduleEnabled: integer("schedule_enabled", { mode: "boolean" }).notNull().default(false),
  lastRunAt: text("last_run_at").notNull().default(""),
  nextRunAt: text("next_run_at").notNull().default(""),
  lastRunStatus: text("last_run_status").notNull().default("idle"),
  status: text("status").notNull().default("active"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const taskRuns = sqliteTable("task_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id")
    .notNull()
    .references(() => tasks.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull().default(""),
  triggerType: text("trigger_type").notNull().default("manual"),
  status: text("status").notNull().default("running"),
  prompt: text("prompt").notNull().default(""),
  error: text("error").notNull().default(""),
  triggeredAt: text("triggered_at").notNull(),
  finishedAt: text("finished_at").notNull().default(""),
  createdAt: text("created_at").notNull(),
});

export const botChannels = sqliteTable("bot_channels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  channelType: text("channel_type").notNull().default("wechat"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  status: text("status").notNull().default("unconfigured"),
  lastError: text("last_error").notNull().default(""),
  credentialsEnc: text("credentials_enc").notNull().default(""),
  accountId: text("account_id").notNull().default(""),
  targetMode: text("target_mode").notNull().default("assistant"),
  modelId: integer("model_id").notNull().default(0),
  promptId: integer("prompt_id").notNull().default(0),
  systemPrompt: text("system_prompt").notNull().default(""),
  defaultProjectId: integer("default_project_id").notNull().default(0),
  worktreeId: integer("worktree_id").notNull().default(0),
  defaultBackend: text("default_backend").notNull().default("builtin"),
  agentModel: text("agent_model").notNull().default(""),
  chatGroupId: integer("chat_group_id").notNull().default(0),
  chatId: integer("chat_id").notNull().default(0),
  activeSessionId: text("active_session_id").notNull().default(""),
  typingIndicator: integer("typing_indicator", { mode: "boolean" }).notNull().default(true),
  autoNotify: integer("auto_notify", { mode: "boolean" }).notNull().default(true),
  maxReplyLength: integer("max_reply_length").notNull().default(4000),
  enableMcp: integer("enable_mcp", { mode: "boolean" }).notNull().default(false),
  enabledMcpServersJson: text("enabled_mcp_servers_json").notNull().default("[]"),
  lastConnectedAt: text("last_connected_at").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
