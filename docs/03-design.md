# 详细设计文档

> **版本**：v2.0  
> **更新日期**：2026-12-22

---

## 1. 数据持久化设计（SQLite WAL + Drizzle ORM）

数据库文件位于 `<dataDir>/dev-platform.db`，启动时由 `apps/server/src/db/index.ts` 初始化，强制开启：
- `PRAGMA journal_mode = WAL;`（支持高并发读写与低延迟追加）
- `PRAGMA foreign_keys = ON;`（保证级联删除完整性）
- `PRAGMA busy_timeout = 5000;`

### 1.1 核心数据表一览（`apps/server/src/db/schema.ts`）

| 表名 | 主键 | 核心用途 | 关键外键 / 约束 |
| :--- | :--- | :--- | :--- |
| `app_configs` | `key` (TEXT) | 通用键值配置（密码哈希、外观、快捷助手、提示词润色、全局 Agent 规则、MCP Gateway 配置等） | JSON 序列化存储 `value_json` |
| `model_services` | `id` (INT) | 模型服务商配置（名称、`baseUrl`、加密 `apiKeyEnc`、`secretRef`、启停状态） | `secretRef` 用于无明文密钥测试 |
| `models` | `id` (INT) | 模型明细（`modelId`、类型、文本/图像/工具能力、上下文/输出 Token 限制） | `service_id -> model_services.id` (CASCADE) |
| `agent_configs` | `backend` (TEXT) | Agent 后端配置（`builtin` / `opencode` / `agy` 路径、模式、权限、空闲超时等） | 主键即后端标识 |
| `agent_models` | `(backend, model_id)` | 外部 Agent 探测同步的模型目录（支持 `variants_json` 变体与单个启停） | 联合主键 |
| `projects` | `id` (INT) | 已注册代码项目（名称、规范化绝对路径、`isGit` 标识） | `path` 唯一约束 |
| `worktrees` | `id` (INT) | 项目 Git Worktree 记录（路径、分支、基准分支） | `project_id -> projects.id` (CASCADE) |
| `sessions` | `id` (TEXT) | AI 编程会话元数据（项目、后端、`nativeSessionId`、Worktree、模型、执行/权限模式） | `project_id -> projects.id` (CASCADE) |
| `session_events` | `id` (INT) | 会话顺序事件流（`sequence`、`type`、`payload_json`），支撑断线重连与历史回放 | `session_id -> sessions.id` (CASCADE) |
| `chat_groups` | `id` (INT) | 纯对话分组（默认模型、绑定提示词、系统提示词、浮窗与 MCP 开关） | — |
| `chats` | `id` (INT) | 纯对话实例（所属分组、标题、模型 ID/名称） | — |
| `chat_messages` | `id` (INT) | 纯对话消息记录（角色、正文、推理过程、图片 JSON、Token 用量、错误码） | `chat_id -> chats.id` (CASCADE) |
| `mcp_servers` | `id` (INT) | 外部 MCP 服务器配置（传输协议、命令/URL、加密 env/headers、发现的工具列表 JSON） | `slug` 唯一约束 |
| `mcp_tool_configs` | `(server_slug, raw_name)` | MCP 单工具粒度的启停、别名与自定义描述覆写 | 联合主键 |
| `prompts` | `id` (INT) | 组织提示词库（名称、类型、描述、正文） | — |
| `coder_plugins` | `id` (TEXT) | 历史兼容表（前端 UI 已移除，后端保留平滑兼容） | — |

### 1.2 大对象存储（`BlobStore`）
`apps/server/src/db/blobs.ts` 在 `<dataDir>/blobs/` 下按内容哈希/ID 持久化大文本或二进制负载，避免超大工具输出直接膨胀 SQLite 主表。

---

## 2. 认证、会话与密钥安全设计

### 2.1 密码初始化与持久化（`apps/server/src/modules/auth/`）
1. **首次启动**：若环境变量传入 `ADMIN_PASSWORD` 则优先使用；否则检查 `app_configs["auth.password_hash"]`。若未设置，`/api/auth/session` 返回 `needsSetup: true`。
2. **设置密码**：调用 `POST /api/auth/setup` 后，使用 `Bun.password.hash(password, { algorithm: "argon2id" })` 计算哈希并写入 `app_configs`，服务重启后自动生效。
3. **会话与 CSRF**：
   - 登录成功后签发内存会话 Token，写入 `HttpOnly; SameSite=Lax; Path=/` Cookie。
   - 同时生成并关联随机 `csrfToken`，由 `/api/auth/session`、`setup`、`login` 返回给前端。
   - `createAuthMiddleware` 拦截所有 `/api/*`（白名单：`/api/health`、`/api/auth/*`、文件预览票据路由），对写请求强制校验 `X-CSRF-Token` 与当前 Session 绑定值一致，否则返回 `403`。

### 2.2 静态凭据加密（`apps/server/src/infra/crypto.ts`）
- `SecretCipher.loadOrCreate(dataDir, envMasterKey)`：优先读取 `MASTER_KEY`（32 字节 Hex），否则自动生成随机 32 字节密钥写入 `<dataDir>/master.key`（权限 `0600`）。
- 使用 `AES-256-GCM`（12 字节随机 IV + 16 字节 AuthTag）加密模型服务 API Key 与 MCP 的 `env`/`headers`，存储格式为 `v1:<ivHex>:<tagHex>:<cipherHex>`。

---

## 3. 内置 Pi SDK 引擎设计（`apps/server/src/engines/pi/`）

### 3.1 执行链路
```text
CodingSessionService / PureChatService
  └─ PiEngine.runTurn(req)
       ├─ resolveModelAndStream() -> ModelConfigService 解析模型与解密 apiKey -> createProviderStreamFn()
       ├─ createCodingTools({ projectRoot: cwd })  (仅 pi-code 模式)
       ├─ buildPiSystemPrompt({ tools, cwd, model, contextFiles, skills, appendSystemPrompt })
       └─ new Agent({ initialState, streamFn }).prompt(req.prompt)
            ├─ agent.subscribe() -> 实时转发 thinking / message / tool_call / tool_result / usage
            └─ stream-bridge.ts -> getCurrentSystemPrompt() + getCurrentTools() -> SSE fetch 调用 LLM
```

### 3.2 `stream-bridge.ts` 协议桥接关键设计
- `@earendil-works/pi-agent-core` 构造的 `TranscriptContext.messages` 中，系统提示词与工具变更通过 `SystemMessage` 的 `sections`、`toolsAdded`、`toolsRemoved` 增量记录。
- `extractSystemAndTools(context)` 直接调用 `@earendil-works/pi-ai` 的 `getCurrentSystemPrompt(context.messages)` 与 `getCurrentTools(context.messages)` 还原当前生效的系统提示词与工具定义，并分别映射为：
  - **OpenAI 兼容接口（`/chat/completions`）**：`tools: [{ type: "function", function: { name, description, parameters } }]`，支持解析 `delta.reasoning_content`、`delta.content` 与流式分片 `delta.tool_calls`。
  - **Anthropic 接口（`/v1/messages`）**：`system` 字段 + `tools: [{ name, description, input_schema }]`，支持解析 `text_delta`、`thinking_delta`、`input_json_delta`。

### 3.3 `pi-code` 默认系统提示词（`system-prompt.ts`）
镜像 `@earendil-works/pi-coding-agent` 的默认结构化提示词构造逻辑，由 `getSystemMessageText` 统一渲染：
- **Preamble**：`"You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code."`
- **`<tools>`**：自动列出当前激活工具的 `promptSnippet`。
- **`<rules>`**：引导使用 `bash` 执行 `ls`/`rg`/`find`，使用 `read` 替代 `cat`/`sed`，使用 `edit` 做批量精确替换，仅在新建或全量重写时使用 `write`。
- **`<project_context>`**：自动加载两层 `AGENTS.md`（`<projectRoot>/AGENTS.md` 优先级高于 `<dataDir>/AGENTS.md`，项目级置后以覆盖全局）。
- **`<skills>`**：按三层优先级（`<projectRoot>/.skills` > `~/.agents/skills` > `<dataDir>/skills`）发现 `SKILL.md` 并注入索引。
- **`<model>` & `<cwd>`**：注入当前模型元信息与规范化工作目录。

### 3.4 默认内置工具集（`tools.ts`）
`pi-code` 模式提供与 Pi Agent 一致的 4 个标准编码工具，所有路径均受 `resolveSafeProjectPath` 保护：

| 工具名 | 参数 Schema | 行为与截断策略 |
| :--- | :--- | :--- |
| `read` | `{ path, offset?, limit? }` | 1-indexed 行偏移读取；头部截断上限 **2000 行或 50KB**，超限时附带 `Use offset=N to continue.` 提示 |
| `bash` | `{ command, timeout? }` | 在项目根目录执行命令，`timeout` 单位为秒；尾部截断上限 **2000 行或 50KB**；支持 `AbortSignal` 与 `killProcessTree` 进程树清理 |
| `edit` | `{ path, edits: [{ oldText, newText }] }` | 针对原文件一次性校验所有替换块唯一且不重叠后原子写回（保留原 CRLF/LF 换行符）；同时向下兼容顶层 `{ oldText, newText }` 参数 |
| `write` | `{ path, content }` | 自动创建父目录并写入 UTF-8 文本文件 |

---

## 4. 外部 ACP Agent 引擎设计（`apps/server/src/engines/acp/`）

### 4.1 适配器与进程管理（`adapters.ts`、`engine.ts`）
- 支持 `opencode`（`opencode acp`）与 `agy`（`agy acp --stdio`）。
- 针对 `agy`，启动前自动调用 `ensureAgyWorkspaceTrusted(dir)` 将项目路径写入 `~/.gemini/antigravity-cli/settings.json` 的 `trustedWorkspaces`，防止子进程因未信任目录阻塞。
- 通过 `Bun.spawn` 建立 stdio NDJSON JSON-RPC 通信，依次执行 `initialize` -> `session/new` -> `session/set_config_option`（设置模型与变体）-> `session/prompt`，实时消费 `session/update` 通知。

### 4.2 模型目录探测（`models.ts`）
- `probeAcpModels(backend, opts)` 启动临时 ACP 子进程并调用 `session/new`，解析返回中的 `configOptions`（`category === "model"` 与 `category === "thought_level"`），将模型清单及变体写入 `agent_models` 表。

### 4.3 人机交互协调器（`elicitation.ts`）
- `InteractionCoordinator` 管理挂起的权限请求（`permission`）与结构化表单请求（`form`）。
- 当 ACP Agent 发出审批请求时，引擎挂起等待 Promise 并通过 `UnifiedEventBus` 推送给前端；用户在 UI 点击允许/拒绝或提交表单后，REST 接口调用协调器 `resolve*` 唤醒引擎继续执行；若会话中止，通过 `AbortSignal` 自动清理挂起请求。

---

## 5. 统一 SSE 事件总线设计（`apps/server/src/modules/events/bus.ts`）

- 前端每个标签页/共享 Worker 仅维护 **1 条** 长连接 `GET /api/events/bus/:uuid`，避免浏览器 HTTP/1.1 同域 6 连接上限问题。
- 客户端通过 `POST /api/events/bus/:uuid/subscriptions` 动态订阅/退订频道（如 `session:<sessionId>`、`chat:<chatId>`），订阅同时服务端立即返回最新快照（`snapshot`），消除订阅窗口期丢事件问题。
- 服务端内置心跳帧保活，客户端断线自动重连并重放订阅集合。

---

## 6. 前端工作台与无头状态池设计（`apps/web`）

- **三栏布局（`AppShell.vue`）**：
  - 左栏 `UnifiedLeftNav`（默认 `248px`，支持 `200–320px` 拖拽缩放与 `Alt+1` 折叠）。
  - 中栏 `CenterStage`（`RouterView` + `<KeepAlive :max="10">` 保持高频页面切换状态）。
  - 右栏 `WorkspaceDockPanel`（仅在会话/新建会话路由显示，支持 `Alt+2` 折叠与最大化，承载文件树、Git 变更树、Monaco 代码/Diff 编辑器与产物预览）。
- **无头多会话保活（`openTabs` + `sessions`）**：
  - 打开的会话进入 `openTabs` 池，通过 `setOpenTabsTrimGuard` 保护正在运行（`running`）或存在待处理权限/表单交互的会话不被自动淘汰。
  - 会话离开标签池时自动退订 SSE 并回收非活跃内存状态。
- **模态设置中心（`SettingsModal.vue`）**：
  - `/settings/*`、`/models/*`、`/agents/*` 路由均以浮层模态方式挂载于工作台之上，关闭后无缝返回 `lastWorkbenchPath`，不打断当前编码会话。
