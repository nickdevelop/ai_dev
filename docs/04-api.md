# API 设计文档

> **基础路径**：`/api`  
> **数据格式**：`application/json; charset=utf-8`（SSE 接口为 `text/event-stream`，文件上传为 `multipart/form-data`，原始文件/下载为二进制流）  
> **更新日期**：2026-12-23

---

## 1. 通用约定

### 1.1 认证与 CSRF 防护
- **会话凭证**：登录/初始化成功后由服务端下发 `HttpOnly; SameSite=Lax` Cookie。
- **CSRF 校验**：除 `/api/auth/setup` 与 `/api/auth/login` 外，所有写请求（`POST`、`PUT`、`PATCH`、`DELETE`）必须在请求头携带 `X-CSRF-Token: <csrfToken>`。
- **免认证白名单**：`GET /api/health`、`/api/auth/*`、`GET /api/projects/:id/files/preview/:ticket/*`（一次性/短时票据鉴权）。

### 1.2 统一错误响应
```json
{
  "code": "invalid_request | unauthorized | csrf_mismatch | not_found | conflict | server_error",
  "detail": "人类可读的错误说明",
  "error": {
    "code": "...",
    "message": "..."
  }
}
```
常用状态码：`200 OK`、`201 Created`、`204 No Content`、`400 Bad Request`、`401 Unauthorized`、`403 Forbidden`（CSRF 失败）、`404 Not Found`、`409 Conflict`、`500 Internal Server Error`。

---

## 2. 系统健康与认证接口

### 2.1 健康检查
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/health` | 返回 `{ status: "ok", runtime: "bun", bunVersion, timestamp }` |

### 2.2 认证管理（`/api/auth`）
| 方法 | 路径 | 说明 | 请求体 / 响应要点 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/session` | 查询当前登录态 | 返回 `{ authenticated, needsSetup, csrfToken }` |
| `POST` | `/api/auth/setup` | 首次初始化管理员密码 | Body: `{ password }`；写入 Argon2id 哈希并签发 Cookie + `csrfToken` |
| `POST` | `/api/auth/login` | 密码登录 | Body: `{ password }`；返回 `{ authenticated, csrfToken }` |
| `POST` | `/api/auth/logout` | 退出登录 | 清除会话并置空 Cookie |

---

## 3. 统一 SSE 事件总线（`/api/events`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/events/bus/:uuid` | 建立单连接 SSE 事件流，服务端按客户端订阅的频道推送实时事件与心跳 |
| `POST` | `/api/events/bus/:uuid/subscriptions` | 订阅频道；Body: `{ channel: "session" \| "chat", targetId }`，返回当前状态 `snapshot` |
| `DELETE` | `/api/events/bus/:uuid/subscriptions/:channel/:targetId` | 取消订阅指定频道 |

---

## 4. 模型服务与模型管理（`/api/model-services`, `/api/models`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/model-services` | 获取所有模型服务商及其下属模型列表（API Key 仅返回 `hasKey` 与 `secretRef`） |
| `POST` | `/api/model-services` | 创建模型服务商（Body: `{ name, baseUrl, apiKey, enabled }`） |
| `POST` | `/api/model-services/fetch-models` | 向目标 `baseUrl/models` 拉取远程可用模型清单（支持传 `apiKey` 或 `secretRef`） |
| `PUT` | `/api/model-services/:id` | 更新模型服务商配置（空 `apiKey` 保留原密钥） |
| `DELETE` | `/api/model-services/:id` | 删除模型服务商并级联删除下属模型 |
| `POST` | `/api/model-services/:id/models` | 为指定服务新增模型配置（`modelId`, `name`, `modelType`, 能力开关, `reasoning`, `defaultThinkingLevel`, `api`, `thinkingLevelMap`, `compat`, Token 上限） |
| `POST` | `/api/models/test` | 测试模型连通性（Body: `{ baseUrl, apiKey \| secretRef, modelId, modelType }`），返回 `{ modelId, latencyMs }` |
| `PUT` | `/api/models/:id` | 更新单个模型配置（含 `reasoning`, `defaultThinkingLevel`, `api`, `thinkingLevelMap`, `compat`） |
| `DELETE` | `/api/models/:id` | 删除单个模型 |

---

## 5. Agent 注册表与后端配置（`/api/agents`, `/api/agent-backends`）

### 5.1 Agent 后端配置（`/api/agents`）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/agents` | 获取所有后端配置（`builtin`、`opencode`、`agy`） |
| `PUT` | `/api/agents/:backend` | 更新后端完整配置（启停等） |
| `PUT` | `/api/agents/:backend/path` | 设置外部 Agent 自定义可执行文件路径 |
| `PUT` | `/api/agents/:backend/mode` | 设置后端运行模式 |
| `PUT` | `/api/agents/:backend/idle-timeout` | 设置子进程空闲超时（分钟） |
| `PUT` | `/api/agents/:backend/permission-mode` | 设置默认权限审批模式 |
| `PUT` | `/api/agents/:backend/history-mode` | 设置历史加载模式 |
| `PUT` | `/api/agents/:backend/subagent-models` | 设置子 Agent 模型映射 |
| `POST` | `/api/agents/:backend/detect` | 检测外部 CLI 是否可用及版本号 |

### 5.2 后端元数据、诊断与模型目录（`/api/agent-backends`）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/agent-backends` | 获取有序后端元数据列表（名称、短名、主题色、可用状态） |
| `GET` | `/api/agent-backends/diagnostics` | 获取全部后端环境诊断信息 |
| `GET` | `/api/agent-backends/:backend/usage` | 获取指定后端会话与 Token 用量统计 |
| `GET` | `/api/agent-backends/:backend/models` | 获取指定后端可用模型列表（`builtin` 动态汇总模型服务并返回 `reasoning`/`thinkingLevels`/`defaultThinkingLevel`/`variants`；ACP 后端读 `agent_models`） |
| `POST` | `/api/agent-backends/:backend/models/refresh` | 触发外部 ACP Agent 实时探测并刷新本地模型目录 |
| `PATCH` | `/api/agent-backends/:backend/models` | 单个切换 ACP 模型启用状态或显示配置（Body: `{ modelId, enabled, ... }`；`builtin` 返回 `400 managed_in_models`） |
| `PUT` | `/api/agent-backends/:backend/models/enabled` | 批量更新某 ACP 后端已启用模型集合（`builtin` 返回 `400 managed_in_models`） |

---

## 6. 项目、文件系统、Git 与 Worktree（`/api/fs`, `/api/projects`）

### 6.1 项目管理与目录浏览
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/fs/browse?path=...` | 浏览服务端本地目录树（用于注册项目选择路径） |
| `GET` | `/api/projects` | 获取已注册项目列表 |
| `GET` / `PUT` | `/api/projects/display-config` | 读取/保存项目列表排序与展示偏好 |
| `POST` | `/api/projects` | 注册已有目录为项目（Body: `{ path, name? }`） |
| `POST` | `/api/projects/create` | 新建目录并注册为项目 |
| `POST` | `/api/projects/:id/name` | 重命名项目 |
| `POST` | `/api/projects/:id/unregister` | 取消注册项目（不删除磁盘代码） |
| `GET` | `/api/projects/:id/instances` | 查询项目活跃执行实例 |
| `GET` | `/api/projects/:id/commands` | 获取项目可用斜杠命令与技能提示 |

### 6.2 项目文件操作（写/删/上传/预览经 `resolveSafeProjectPath` 校验；只读接口支持绝对路径）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/projects/:id/files` | 列出项目文件扁平清单（支持 `worktreeId`） |
| `GET` | `/api/projects/:id/files/search-content` | 按关键词/正则全文检索文件内容 |
| `GET` | `/api/projects/:id/files/tree` | 按目录懒加载文件树节点 |
| `GET` / `PUT` | `/api/projects/:id/files/content` | 读取（经 `resolveSafeReadablePath`，支持绝对路径只读；相对路径越界返回 `403 path_escapes_project_root`） / 保存（严格限制在项目根内）UTF-8 文本文件内容 |
| `GET` | `/api/projects/:id/files/raw` | 获取文件原始字节流（图片/PDF 等；经 `resolveSafeReadablePath`，支持绝对路径只读） |
| `GET` | `/api/projects/:id/files/download` | 附件下载指定文件（经 `resolveSafeReadablePath`，支持绝对路径只读） |
| `POST` | `/api/projects/:id/files/upload` | 上传文件到项目目录 |
| `DELETE` | `/api/projects/:id/files` | 删除项目内指定文件 |
| `POST` | `/api/projects/:id/files/preview-ticket` | 签发短时预览票据 |
| `GET` | `/api/projects/:id/files/preview/:ticket/*` | 凭票据预览静态 HTML/资源（支持 iframe 渲染） |

### 6.3 Git 与 Worktree
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/projects/:id/git-info` | 获取当前分支、仓库状态摘要 |
| `GET` | `/api/projects/:id/git/status` | 获取变更文件列表（已暂存/未暂存/未跟踪） |
| `GET` | `/api/projects/:id/git/commits` | 获取提交日志列表 |
| `GET` | `/api/projects/:id/git/diff` | 获取工作区文件或指定 Commit 的 Diff |
| `POST` | `/api/projects/:id/git/stage` | 暂存指定路径（Body: `{ paths: string[] }`） |
| `POST` | `/api/projects/:id/git/unstage` | 取消暂存 |
| `POST` | `/api/projects/:id/git/discard` | 丢弃工作区未暂存修改 |
| `POST` | `/api/projects/:id/git/commit` | 提交暂存区更改（Body: `{ message }`） |
| `GET` / `POST` | `/api/projects/:id/git/branches` | 列出分支 / 创建或切换分支 |
| `GET` / `POST` | `/api/projects/:id/worktrees` | 列出 / 创建 Git Worktree |
| `DELETE` | `/api/projects/:id/worktrees/:wtId` | 删除指定 Git Worktree |

---

## 7. AI 编程会话（`/api/sessions`, `/api/projects/:id/sessions`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/sessions/recent` | 获取跨项目最近会话（支持 `limit`、`includeRunning`；临时任务返回 `isTemporary: true` 与 `tempFileCount`） |
| `POST` | `/api/sessions` | 创建无项目临时任务（仅允许 `backend: "builtin"`，否则返回 `400 temp_task_builtin_only`；自动在 `<dataDir>/temp-tasks/<sessionId>` 创建独立目录与隐藏系统项目，返回 `201 { session }`） |
| `GET` | `/api/projects/:id/sessions` | 获取指定项目的会话列表（默认排除 `sessionKind = "employee_child"` 子会话） |
| `POST` | `/api/projects/:id/sessions` | 创建新会话并可选发送首条消息（Body: `{ backend, model?, worktreeId?, permissionMode?, executionMode?, mcpTags?, message? }`） |
| `POST` | `/api/projects/:id/sessions/prewarm` | 预热新建会话草稿环境 |
| `DELETE` | `/api/projects/:id/sessions/prewarm/:draftId` | 释放预热会话 |
| `GET` | `/api/projects/:id/sessions/:sessionId/history` | 获取会话持久化事件历史 |
| `GET` | `/api/projects/:id/sessions/:sessionId/children` | 获取指定父会话的已召唤员工清单（`summonedEmployees`）与 AI 员工子会话列表（`children`） |
| `GET` | `/api/projects/:id/sessions/:sessionId/children/:childId/history` | 只读获取指定子会话详情与事件历史（严格校验父子归属） |
| `POST` | `/api/projects/:id/sessions/:sessionId/history/reload` | 重新从存储加载会话历史 |
| `POST` | `/api/projects/:id/sessions/:sessionId/continue` | 在已有会话上追加新一轮对话 |
| `POST` | `/api/projects/:id/sessions/:sessionId/messages` | 发送用户消息触发执行（对 `employee_child` 子会话返回 `403 child_session_read_only`） |
| `POST` | `/api/projects/:id/sessions/:sessionId/stop` | 停止当前运行轮次 |
| `POST` | `/api/projects/:id/sessions/:sessionId/interrupt` | 中断当前轮次并中止子进程/流 |
| `DELETE` | `/api/projects/:id/sessions/:sessionId` | 删除会话及其事件记录；对临时任务支持查询参数 `?deleteFiles=true\|false`（默认 `true` 同时安全删除 `<dataDir>/temp-tasks/<sessionId>` 目录，传 `false` 仅删记录并保留磁盘文件） |
| `GET` | `/api/projects/:id/sessions/:sessionId/commands` | 获取会话可用命令列表 |
| `GET` | `/api/projects/:id/sessions/:sessionId/turns/activity` | 查询当前轮次活跃状态 |
| `POST` | `/api/projects/:id/sessions/:sessionId/permission/:requestId/reply` | 响应权限审批请求 |
| `POST` | `/api/projects/:id/sessions/:sessionId/form/:formId/reply` | 响应结构化表单提问 |

---

## 8. 纯对话与对话分组（`/api/chats`, `/api/chat-groups`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` / `POST` | `/api/chats` | 列出对话 / 新建对话并发送首条消息 |
| `POST` | `/api/chats/ephemeral/stream` | 无落库流式对话（SSE，支持 `context` 与默认附带的 `attachedPrompts` 提示词上下文） |
| `GET` / `PUT` / `DELETE` | `/api/chats/:id` | 获取对话详情（含消息）/ 重命名或改模型 / 删除对话 |
| `POST` | `/api/chats/:id/messages` | 追加消息并异步流式生成回复 |
| `POST` | `/api/chats/:id/stop` | 中止当前生成 |
| `POST` | `/api/chats/:id/regenerate` | 重新生成最后一条助手回复 |
| `POST` | `/api/chats/:id/messages/:messageId/edit` | 编辑历史用户消息并截断重算 |
| `GET` / `POST` | `/api/chat-groups` | 列出 / 创建对话分组 |
| `PUT` / `DELETE` | `/api/chat-groups/:id` | 更新 / 删除对话分组 |
| `POST` | `/api/chat-groups/:id/reset-prompt` | 重置分组系统提示词为默认值 |

---

## 9. MCP 管理与提示词库（`/api/mcp`, `/api/prompts`）

### 9.1 MCP（`/api/mcp`）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/mcp/overview` | 获取 MCP 总览（Gateway 状态、已接入服务、可同步 Agent 列表） |
| `PUT` | `/api/mcp/gateway/settings` | 更新 MCP Gateway 开关与配置 |
| `POST` | `/api/mcp/gateway/token` | 获取或生成 Gateway Token |
| `POST` | `/api/mcp/gateway/rotate-token` | 轮换 Gateway Token |
| `POST` / `DELETE` | `/api/mcp/agents/:backend/sync` | 同步 / 移除向外部 Agent 写入的 MCP 配置 |
| `GET` / `POST` | `/api/mcp/servers` | 列出 / 新增外部 MCP 服务器 |
| `POST` | `/api/mcp/servers/test` | 测试外部 MCP 连接与工具发现 |
| `PUT` / `DELETE` | `/api/mcp/servers/:id` | 更新 / 删除外部 MCP 服务器 |
| `POST` | `/api/mcp/servers/:id/reconnect` | 重连指定 MCP 服务器 |
| `PUT` | `/api/mcp/builtin/:slug` | 开启或关闭指定内置 MCP 能力服务（`{ enabled: boolean }`） |
| `PUT` | `/api/mcp/server-tools/:slug` | 更新指定 MCP 服务下各工具的启停、别名、描述与多标签（`tags?: string[]`） |
| `GET` | `/api/mcp/tags` | 获取所有可见 MCP 标签（`{ tags: string[], items: McpTagDto[] }`，含内置 `global`「默认」） |
| `POST` | `/api/mcp/tags` | 新增自定义标签（Body: `{ code?, name, color? }`；未填 `code` 时自动生成） |
| `PUT` | `/api/mcp/tags/:code` | 更新标签显示名称与颜色（`code` 不可修改） |
| `DELETE` | `/api/mcp/tags/:code` | 删除自定义标签（若有工具引用返回 `409 tag_in_use`，带 `?force=1` 级联移除） |
| `GET` / `PUT` | `/api/mcp/roles/:roleId/tools` | 读取 / 保存指定 AI 员工授权的 MCP 工具（通过隐藏标签 `emp_role_<roleId>` 绑定） |
| `GET` / `POST` | `/api/mcp/employee-tools` | 列出 / 新建 AI 员工定制 MCP 工具映射（默认为空，默认超时 900s / 15 分钟） |
| `PUT` / `DELETE` | `/api/mcp/employee-tools/:id` | 更新 / 删除指定 AI 员工定制 MCP 工具映射 |

### 9.2 组织提示词库（`/api/prompts`）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` / `POST` | `/api/prompts` | 列出 / 新建提示词模板 |
| `GET` / `PUT` / `DELETE` | `/api/prompts/:id` | 读取 / 更新 / 删除单条提示词 |

---

## 10. 平台设置（`/api/settings`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` / `PUT` | `/api/settings/model-defaults` | 读取 / 更新全局默认模型思考级别（`{ defaultThinkingLevel }`，`pi-code` 与 `pi-chat` 共用，默认 `"medium"`） |
| `GET` / `PUT` | `/api/settings/appearance` | 读取 / 更新外观主题、字号与会话内容最大宽度（`chatMaxWidth`，默认 `700`，范围 `600~960` px）设置 |
| `GET` / `PUT` | `/api/settings/quick-assistant` | 读取 / 更新快捷助手配置 |
| `GET` / `PUT` | `/api/settings/prompt-polish` | 读取 / 更新提示词润色配置 |
| `GET` / `PUT` | `/api/settings/session-title` | 读取 / 更新会话标题生成模型配置（`modelId > 0` 即视为开启） |
| `GET` / `PUT` | `/api/settings/agent-general` | 读取 / 更新全局 Agent 规则（`AGENTS.md`） |
| `GET` / `DELETE` | `/api/settings/agent-data/sessions` | 查看 / 清理内置 Agent 会话数据（支持按 `:id` 单删或全清） |

> 注：历史兼容端点 `/api/settings/engines*` 及 `coder_plugins` 表已于 v2.0.0-alpha.3 下线。

---

## 11. 组织能力、自动化与统一 MCP 网关

| 模块 | 挂载前缀 | 核心能力 |
| :--- | :--- | :--- |
| **知识库** | `/api/knowledge` | 知识库 CRUD、目录树、Markdown 文档读写/移动/重命名、收件箱建议 |
| **长期记忆** | `/api/memories`, `/api/settings/memory` | 记忆 CRUD、混合检索（向量 + 词法）、Embedding 重建索引、召回策略配置 |
| **AI 员工与团队** | `/api/roles`, `/api/groups` | 角色定义、团队成员编排、协同会话创建、Flow 运行控制与消息流（SSE 频道已独立为 `flow_runs`） |
| **定时任务** | `/api/tasks` | 任务 CRUD、单次/Cron 定时触发、运行记录查询（`/api/tasks/:id/runs`，SSE 频道为 `tasks`） |
| **渠道机器人** | `/api/bot` | 渠道描述符、配置启停、扫码登录状态、上下文重置 |
| **MCP 网关** | `/mcp` | JSON-RPC 2.0 Streamable HTTP 网关（支持全局 Token 与会话作用域 `mcs_` HMAC Token；按会话 `mcpTags` 动态过滤工具，外部全局 Token 与子会话严格屏蔽 `employees` 工具） |
