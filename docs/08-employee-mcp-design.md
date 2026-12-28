# AI 员工 MCP 能力与会话标签动态注入设计方案

> 状态：设计定稿 & 待实施
> 相关文档：[03-design.md](./03-design.md) · [04-api.md](./04-api.md) · [05-frontend-standards.md](./05-frontend-standards.md) · [06-backend-standards.md](./06-backend-standards.md)

## 1. 背景与目标

在研发工作台的编码会话中，主 Agent 经常需要执行大量代码检索或专项调研（如跨仓库查找调用链）。若全部由主 Agent 使用高成本模型执行，既浪费 Token，又会把大量试错过程污染主会话上下文。

本方案将平台已有的 **AI 员工（`agent_roles`）** 封装为受控的 **MCP 能力**，实现以下目标：

1. **按需暴露、拒绝滥用**：平台内置「AI 员工」MCP 能力（`slug = "employees"`），**默认为空**；用户按需动态创建定制 MCP 工具（如 `explore` → 绑定「代码探索」员工），绝不向 Agent 暴露原始 `create_session` 接口。
2. **多标签动态注入**：支持为所有 MCP 工具（内置、外部、AI 员工定制工具）打多个标签（如 `编码类`、`办公类`、`只读`）。创建新主会话时手动选择标签（**默认为空，不记住上次偏好**），仅将匹配标签的 MCP 工具注入当前会话。
3. **统一网关、会话作用域隔离**：复用现有统一 `/mcp` 网关（Streamable HTTP），通过会话作用域 HMAC 凭证在服务端动态过滤 `tools/list` 与 `tools/call`，同时支持 `builtin`（Pi SDK 进程内）与外部 ACP 引擎（`opencode` / `agy`）。
4. **支持受控追问、严禁套娃**：返回值携带 `child_session_id`，主 Agent 可在强相关场景下追问同一子会话（工具描述引导**非必要不追问**）；子会话在运行时硬性屏蔽所有员工 MCP 工具，彻底禁止套娃。
5. **只读可观测子会话**：子会话不自动归档、不污染左侧主会话列表、**不允许人工追问**；在右侧 `WorkspaceDockPanel` 新增常驻「子会话」Tab，同时展示**已召唤的员工清单**与子会话列表，点击后在右侧面板内以只读视图查看完整对话详情。

---

## 2. 数据模型设计（SQLite / Drizzle，迁移版本 v4）

### 2.1 新增表 `employee_mcp_tools`

存储用户动态创建的「AI 员工 → MCP 工具」映射：

| 字段 | 类型 | 约束 / 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER | PK AUTOINCREMENT | 主键 |
| `tool_name` | TEXT | UNIQUE NOT NULL | 对外暴露的 MCP 工具名（如 `explore`），仅支持 `^[A-Za-z][A-Za-z0-9_-]{0,63}$` |
| `role_id` | INTEGER | NOT NULL, FK → `agent_roles.id` ON DELETE CASCADE | 绑定的 AI 员工 ID |
| `description` | TEXT | NOT NULL DEFAULT `''` | 路由说明（重点写清 *何时用 / 何时不用*） |
| `enabled` | INTEGER | NOT NULL DEFAULT `1` | 启用开关 |
| `tags_json` | TEXT | NOT NULL DEFAULT `'[]'` | 多标签 JSON 数组，如 `["编码类","只读"]` |
| `timeout_seconds` | INTEGER | NOT NULL DEFAULT `300` | 单次子会话执行超时（秒，范围 15–1800） |
| `created_at` | TEXT | NOT NULL | ISO 时间戳 |
| `updated_at` | TEXT | NOT NULL | ISO 时间戳 |

### 2.2 扩展表 `mcp_tool_configs`

为内置能力与外部 MCP 工具提供多标签支持：

- 新增列 `tags_json TEXT NOT NULL DEFAULT '[]'`

### 2.3 扩展表 `sessions`

记录父子会话归属、会话类型、触发工具与当前会话所选 MCP 标签：

- `parent_session_id TEXT NOT NULL DEFAULT ''`（并建立索引 `idx_sessions_parent_id`）
- `session_kind TEXT NOT NULL DEFAULT 'normal'`（`'normal'` | `'employee_child'`）
- `created_by_tool TEXT NOT NULL DEFAULT ''`（子会话对应的定制工具名，如 `explore`）
- `role_id INTEGER NOT NULL DEFAULT 0`（子会话绑定的 `agent_roles.id`）
- `mcp_tags_json TEXT NOT NULL DEFAULT '[]'`（主会话创建时显式勾选的 MCP 标签）

> 兼容规则：原有 `kind` 字段（`'agent'` | `'collab'`）保持不变；`session_kind` 专门区分普通会话与 AI 员工子会话。主列表与最近会话默认过滤掉 `session_kind = 'employee_child'`。

---

## 3. MCP 网关、动态注入与安全隔离

### 3.1 会话作用域令牌（`mcs_` HMAC-SHA256）

在 `McpService` 中提供签名与验证能力（密钥基于网关密钥派生，支持轮换即时失效，校验使用 `timingSafeEqual`）：

```ts
export interface McpSessionScope {
  mode: "session";
  sessionId: string;
  projectId: number;
  worktreeId?: number;
  mcpTags: string[];
  isEmployeeChild: boolean;
}
```

- **格式**：`mcs_<base64url(jsonPayload)>.<base64url(hmacSha256)>`
- **认证分支**（`/mcp`）：
  1. `Bearer mcs_...`：校验签名并解析 `McpSessionScope`：
     - `tools/list`：按 `allowedTags: scope.mcpTags` 过滤；若 `scope.mcpTags.length === 0`，返回空列表 `[]`；若 `scope.isEmployeeChild === true`，硬性剔除所有 `serverSlug === "employees"` 工具。
     - `tools/call`：以同样规则校验工具可见性，并将 `scope` 作为 `McpCallContext` 传入执行器。
  2. `Bearer <全局网关 Token>`（外部独立客户端）：
     - 无父会话上下文，保留现有内置/外部工具，**硬性隐藏并拒绝调用所有 `employees` 工具**。

### 3.2 工具契约与防伪造原则

每个定制员工 MCP 工具的 `inputSchema` 固定为极简结构：

```json
{
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "description": "交给该 AI 员工的任务描述或追问内容"
    },
    "child_session_id": {
      "type": "string",
      "description": "可选：仅当新问题强依赖上一轮子会话上下文时传入；无关任务请留空以新建子会话"
    }
  },
  "required": ["prompt"]
}
```

工具暴露给模型的 `description` 会自动附带简短追问纪律说明：
- 仅在上下文强相关时复用 `child_session_id` 追问，无关任务直接新建子会话。
- `parent_session_id` 与工作区 `cwd` 由服务端根据调用上下文自动推导，模型无需也无权指定。

### 3.3 硬性防套娃与只读边界

1. **禁止套娃**：
   - `builtin`（Pi）：子会话执行时 `mcpContext.isEmployeeChild = true` 且 `mcpTags = []`，`buildCustomTools` 不挂载任何员工 MCP 工具。
   - `acp`（`opencode` / `agy`）：子会话拿到的 `mcs_` Token 携带 `isEmployeeChild: true`，`/mcp` 拒绝返回与执行任何员工 MCP 工具。
   - 员工工具执行器入口再次校验 `if (ctx.isEmployeeChild) throw new Error(...)`（纵深防御）。
2. **禁止人工追问**：
   - `CodingSessionService.startTurn` 默认拒绝 `sessionKind === "employee_child"`，返回 `child_session_read_only`（HTTP `403`）；仅内部员工工具执行器可通过显式内部选项 `allowEmployeeChildTurn: true` 触发。
3. **归属校验**：
   - 传 `child_session_id` 追问时，必须同时满足：`sessionKind === 'employee_child'`、`parentSessionId === ctx.sessionId`、`projectId === ctx.projectId`、`createdByTool === toolName`。

### 3.4 执行流程

```mermaid
sequenceDiagram
  participant Main as "主 Agent 会话 (pi / opencode / agy)"
  participant GW as "统一 MCP 网关 (/mcp) / Pi 进程内"
  participant Exec as "员工工具执行器 (CodingSessionService)"
  participant Child as "AI 员工子会话 (role backend/model)"
  participant UI as "右侧 WorkspaceDockPanel (子会话 Tab)"

  Main->>GW: tools/call explore(prompt, child_session_id?) + Scoped Context
  GW->>Exec: 验证非子会话 + 校验标签 + 绑定 parentSessionId/cwd
  Exec->>Child: 新建或续接 employee_child 会话 (isEmployeeChild=true, mcpTags=[])
  Exec-->>UI: SSE child_session_updated
  Exec->>Child: startTurn + waitForTurn(timeoutMs, autoResolveInteractions)
  Child-->>Exec: 完成摘要 / 错误
  Exec-->>UI: SSE child_session_updated
  Exec-->>Main: { child_session_id, tool_name, employee_name, status, summary, duration_ms }
```

---

## 4. API 接口设计

### 4.1 MCP 标签与员工定制工具接口（`/api/mcp`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/mcp/tags` | 返回所有 MCP 工具中出现过的去重标签列表 `{ tags: string[] }` |
| `PUT` | `/api/mcp/server-tools/:slug` | 扩展支持 `tags?: string[]` 保存工具多标签 |
| `GET` | `/api/mcp/employee-tools` | 获取全部自定义员工 MCP 工具列表 |
| `POST` | `/api/mcp/employee-tools` | 新建员工 MCP 工具映射（含 `toolName`、`roleId`、`description`、`tags`、`enabled`、`timeoutSeconds`） |
| `PUT` | `/api/mcp/employee-tools/:id` | 更新员工 MCP 工具映射 |
| `DELETE` | `/api/mcp/employee-tools/:id` | 删除员工 MCP 工具映射 |

### 4.2 会话接口扩展（`/api/projects/:id/sessions`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/projects/:id/sessions` | 请求体新增 `mcpTags?: string[]`（默认 `[]`） |
| `GET` | `/api/projects/:id/sessions` | 默认排除 `session_kind = 'employee_child'`；返回 DTO 含 `mcpTags`、`parentSessionId`、`sessionKind`、`createdByTool`、`roleId` |
| `GET` | `/api/projects/:id/sessions/:sessionId/children` | 返回 `{ children, summonedEmployees }`（子会话列表 + 已召唤员工聚合清单） |
| `GET` | `/api/projects/:id/sessions/:sessionId/children/:childId/history` | 只读获取指定子会话详情与事件历史（严格校验归属关系） |
| `POST` | `/api/projects/:id/sessions/:sessionId/messages` | 对 `employee_child` 返回 `403 child_session_read_only` |

---

## 5. 前端 UI 设计（保持三栏紧凑结构）

遵循 `apps/web/src/style.css` 变量与三栏布局红线：

1. **MCP 管理页（`apps/web/src/features/mcp/`）**
   - 在 `McpToolEditDialog.vue` 增加「标签」多选/可创建输入（`el-select multiple filterable allow-create`）。
   - 在 `McpToolList.vue` 展示工具的多标签徽标。
   - 在 `McpSettingsView.vue` 的 `services` / `builtin` 中，当选中 `employees` 内置能力时，提供完整的定制工具增删改查入口（工具名、绑定 AI 员工、路由描述、多标签、超时、启停开关），默认空态给出清晰引导。
2. **新建会话面板（`NewSessionPanel.vue`）**
   - 在上下文选择栏新增轻量多标签选择器（`MCP 标签`），选项来自 `GET /api/mcp/tags`。
   - **默认不勾选任何标签，且不读取/写入本地偏好**；每次创建与重置时均清空为 `[]`。
3. **右侧工作空间（`FileSidebar.vue` / `WorkspaceDockPanel.vue`）**
   - 在「工作空间」面板内部的子标签栏（与「文件」并列；Git 项目下可在「文件」地址栏勾选「提交记录」切换至提交/变更面板）提供子标签「**子会话**」（不再作为文件编辑区顶部固定标签，显示当前会话的子会话数量徽标；仅在会话上下文且 `viewMode === 'full'` 时显示）。
   - 面板内容分为两层（点击可进入只读详情并一键返回）：
     - **顶部：已召唤的员工清单**（员工名称、工具名、后端/模型、调用次数、运行中状态指示）。点击某位员工可筛选其对应的子会话，再次点击取消筛选。
     - **列表：子会话列表**（工具名、员工名、状态、首条任务摘要、更新时间）。
     - **只读详情视图**：在右侧面板内直接渲染该子会话的完整消息、思考与工具调用记录，**无任何输入/追问控件**，顶部显式标注「只读 · 仅由父会话 Agent 驱动」。
   - 订阅主会话 SSE `child_session_updated` 事件自动刷新列表与详情。

---

## 6. 分步改造计划

1. **Schema & 迁移**：更新 `apps/server/src/db/schema.ts`、`apps/server/src/db/index.ts`（`INIT_SQL` + v4 迁移）与 `packages/shared/src/schemas/mcp.ts`。
2. **MCP 服务与网关**：在 `McpService` 实现 `employee_mcp_tools` CRUD、工具多标签、`mcs_` HMAC 作用域凭证、标签过滤与防套娃规则；更新 `gateway.ts` 与 `routes.ts`。
3. **会话与引擎集成**：更新 `CodingSessionService`、`PiEngine`、`app.ts`、`sessions/routes.ts`：
   - 会话创建接收 `mcpTags`；
   - `pi` 与 `acp` 注入会话作用域上下文；
   - 注册 `employees` 内置能力及执行器（创建/续接子会话、等待完成、推送 SSE）；
   - 新增子会话清单/详情只读接口并拦截人工追问。
4. **前端 API、Store 与界面**：
   - 更新 `apps/web/src/api/mcp.ts`、`api/sessions.ts`、`stores/mcp.ts`、`stores/sessions.ts`、`stores/workspaceDock.ts`；
   - 新增 `EmployeeMcpToolDialog.vue` 并升级 `McpToolEditDialog.vue`、`McpToolList.vue`、`McpSettingsView.vue`；
   - 在 `NewSessionPanel.vue` 加入不记住偏好的多标签选择器；
   - 新增 `SubSessionsPanel.vue` 并作为子标签挂载到 `FileSidebar.vue`（「工作空间」面板内）。
5. **文档与验证**：
   - 更新 `docs/04-api.md`、`docs/README.md`；
   - 在 `apps/server/tests/v2_aligned.test.ts` 新增端到端测试，覆盖：定制员工工具 CRUD、多标签过滤、新建/追问子会话、归属校验、硬性防套娃、禁止人工追问、`/mcp` 作用域凭证鉴权、已召唤员工清单聚合；
   - 执行 `bun run typecheck`、`bun test apps/server/tests/v2_aligned.test.ts`、`bun scripts/build.ts --target=current`。
