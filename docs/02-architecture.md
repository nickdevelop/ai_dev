# 项目架构文档

> **版本**：v2.0（Bun Workspaces Monorepo）  
> **更新日期**：2026-12-23

---

## 1. 总体架构视图

`dev_platform` 采用 **前后端同仓（Monorepo）+ 单进程服务托管 SPA + 双 AI 引擎插件化** 架构。后端由单一 Bun 进程承载全部 HTTP API、SSE 事件总线、SQLite 存储、Pi SDK 运行时与 ACP 外部子进程调度，并直接托管构建后的 Vue 3 静态前端。

```mermaid
flowchart TB
  subgraph Clients["客户端形态"]
    Browser["Web 浏览器 (远程/本地)"]
    Electron["Electron 桌面端 (apps/desktop)"]
  end

  subgraph Frontend["前端工作台 (apps/web — Vue 3 + Pinia + Monaco)"]
    Shell["AppShell 三栏工作台 + SettingsModal"]
    Stores["Pinia Stores + 无头多会话状态池"]
    BusClient["SharedWorker / EventSource SSE 总线客户端"]
  end

  subgraph Server["统一后端服务 (apps/server — Bun + Hono)"]
    Static["静态资产托管 & SPA Fallback"]
    AuthMW["Auth & CSRF 中间件"]
    Modules["业务模块层 (16 个领域模块)"]
    EventBus["UnifiedEventBus (单连接多频道 SSE)"]
    subgraph Engines["双 AI 执行引擎"]
      PiEngine["PiEngine (Pi SDK: pi-code / pi-chat)"]
      AcpEngine["AcpEngine (ACP NDJSON: opencode / agy)"]
    end
    Infra["基础设施层 (SQLite WAL / SecretCipher / fs-guard / process-tree)"]
  end

  subgraph External["外部依赖与系统资源"]
    LLM["模型服务商 API (OpenAI 兼容 / Anthropic)"]
    CLI["外部 CLI Agent (opencode / agy)"]
    MCP["外部 MCP Servers (stdio / HTTP / SSE)"]
    FS["本地项目目录 & Git / Worktrees"]
  end

  Browser --> Static
  Electron -->|托管/连接| Server
  Electron --> Frontend
  Browser --> Frontend
  Frontend -->|REST API + Cookie/CSRF| AuthMW
  BusClient -->|SSE /api/events/bus/:uuid| EventBus
  AuthMW --> Modules
  Modules --> EventBus
  Modules --> PiEngine
  Modules --> AcpEngine
  Modules --> Infra
  PiEngine --> LLM
  PiEngine --> FS
  AcpEngine --> CLI
  Modules --> MCP
  Infra --> FS
```

---

## 2. Monorepo 工作区拓扑

根目录 `package.json` 通过 Bun Workspaces 组织 4 个子包：

| 工作区包 | 包名 | 职责 | 关键依赖 |
| :--- | :--- | :--- | :--- |
| `packages/shared` | `@dev-platform/shared` | 前后端共享的数据结构、事件类型与 Zod 契约 | `zod` |
| `apps/server` | `@dev-platform/server` | 后端 HTTP/SSE 服务、数据库、AI 双引擎、静态前端托管 | `hono`, `drizzle-orm`, `@earendil-works/pi-*`, `@agentclientprotocol/sdk`, `zod` |
| `apps/web` | `@dev-platform/web` | 三栏研发工作台 SPA（会话、文件/Diff、Git、纯对话、MCP、设置） | `vue`, `pinia`, `vue-router`, `element-plus`, `tailwindcss`, `monaco-editor`, `marked`, `mermaid`, `@plantuml/core` |
| `apps/desktop` | `@dev-platform/desktop` | Electron 桌面外壳：拉起本地 server 二进制、全局快捷键、独立快捷助手窗口 | `electron`, `typescript` |

---

## 3. 后端分层架构（`apps/server`）

后端遵循 **入口装配 -> 中间件 -> 领域模块 -> 引擎层 -> 基础设施与数据层** 的清晰分层：

1. **进程入口层（`src/index.ts`）**
   - 解析 CLI 参数（`--host`、`--port`、`--data-dir`、`--web-dist`、`--self-test`）与环境变量（`HOST`、`PORT`、`DATA_DIR`、`WEB_DIST_DIR`、`ADMIN_PASSWORD`、`MASTER_KEY`）。
   - 自动探测静态前端目录 `web/dist/index.html`；启动 `Bun.serve`（`idleTimeout: 255` 适配长连接 SSE）并注册 `SIGINT`/`SIGTERM` 优雅退出。
2. **应用装配层（`src/app.ts`）**
   - `createApp(options)` 统一实例化 `AppDb`、`SecretCipher`、`AuthService`、`UnifiedEventBus`、`InteractionCoordinator`、`PiEngine` 及所有领域 Service，挂载 CORS、健康检查、认证中间件、全量业务路由（含 `/mcp` Gateway）与 SPA Fallback。
   - 该函数完全无全局副作用，可直接被集成测试复用（支持注入 `customStreamFn` 与 `fetcher`）。
3. **领域模块层（`src/modules/*`）**
   - 每个业务域以 `routes.ts`（HTTP 路由与参数校验）+ `service.ts`（业务逻辑与数据访问）组织：
     - 核心工作台：`auth`、`events`、`models`、`agents`、`projects`、`sessions`、`chat`、`mcp`、`prompts`、`settings`。
     - 组织与自动化：`knowledge`、`memory`、`roles`、`groups`（含 `FlowEngine`）、`tasks`（含 `croner` 调度）、`bot`（微信渠道适配器）。
4. **AI 引擎层（`src/engines/*`）**
   - **`src/engines/pi/`**：封装 `@earendil-works/pi-coding-agent`（`createAgentSession`）、`@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai`，负责模型解析、SSE 流桥接（`stream-bridge.ts`）、SQLite 会话存储（`session-store.ts`）与 `AGENTS.md` / `Skills` 发现（`skills.ts`）。
   - **`src/engines/acp/`**：封装外部 ACP CLI 长驻进程管理（`adapters.ts`、`host.ts`）与模型探测同步（`models.ts`）；人机交互协调器 `InteractionCoordinator` 上移至 `src/engines/elicitation.ts`，供 Pi 与 ACP 引擎共用。
5. **基础设施与存储层（`src/db/`, `src/infra/`）**
   - `db/index.ts` + `db/schema.ts`：统一内置 `node:sqlite`（WAL 模式 + 外键开启，兼容 Bun 1.5+ 与 Electron Node 22+）+ Drizzle ORM。
   - `db/blobs.ts`：大内容 Blob 落盘存储（`<dataDir>/blobs/`）。
   - `<dataDir>/temp-tasks/<sessionId>/`：无项目临时任务独立工作目录，由 `ProjectService` 以隐藏系统项目（`isSystem = true`、`systemKey = "temp_task:<sessionId>"`）托管，无缝复用工作区面板、文件树、Diff 与路径防穿越机制。
   - `infra/runtime.ts`：Bun 与 Node/Electron 双运行时兼容层（文件响应、PATH 查找、进程启动、HTTP/SSE 服务、密码哈希）。
   - `infra/crypto.ts`：`SecretCipher`（AES-256-GCM 加密，主密钥存储于 `<dataDir>/master.key` 或环境变量 `MASTER_KEY`）。
   - `infra/fs-guard.ts`：严格的项目路径规范化与目录穿越防护。
   - `infra/process-tree.ts`：跨平台子进程树终止（防止终端/命令超时或中断后残留孤儿进程）。

---

## 4. 前端分层架构（`apps/web`）

前端采用 **Feature-Sliced（按业务特性划分）+ Pinia 状态层 + 统一 API 客户端** 架构：

- **`src/api/`**：封装 `client.ts`（统一处理 Cookie、CSRF Token 自动附带、401 全局跳转登录）及各业务域 REST/SSE 客户端。
- **`src/stores/`**：23 个 Pinia Store（外加 `sessionHistoryState.ts` 辅助模块），按职责划分为基础状态与工作台运行态（含 `knowledge`、`memories`、`roles`、`groups`、`tasks`、`bot`）。
- **`src/features/`**：
  - `workspace/`：`AppShell.vue` 三栏主壳、`UnifiedLeftNav.vue` 左侧导航、`WorkspaceDockPanel.vue` 右侧文件/Diff 停靠区。
  - `chat/`：编程会话面板（`SessionChatPanel.vue`）、新建会话（`NewSessionPanel.vue`）、纯对话（`pure/ChatPanel.vue`）、快捷助手（`quick/`）、交互审批卡片（`interactions/`）、Markdown/代码/工具渲染（`rendering/`）。
  - `files/`：文件树、变更树、Monaco 代码编辑与 Diff、HTML/Markdown/PlantUML/图片产物预览。
  - `models/`、`agents/`、`mcp/`、`prompts/`、`projects/`、`settings/`：各治理与配置视图。
- **`src/shared/` & `src/theme/`**：公共组件、样式体系、桌面端能力探测（`desktop.ts`）与主题令牌动态注入。

---

## 5. 部署与打包架构

### 5.1 零原生插件与类型检查构建门禁（`scripts/build.ts`）
构建流水线按 5 个阶段严格执行：
1. **Gate 1（原生依赖门禁）**：递归扫描 `node_modules`，禁止服务端运行时必需依赖出现任何 `.node` 或 `.wasm` 文件（前端/Electron 构建期工具及未加载的可选语音依赖 `silk-wasm` 列入显式白名单，不进入后端必需产物）。
2. **Gate 2（全工作区类型检查门禁）**：执行 `bun run typecheck`（`server` + `web` + `desktop`）。
3. **前端构建**：执行 `vite build` 生成 `apps/web/dist`。
4. **桌面端编译**：执行 `tsc -p apps/desktop/tsconfig.json` 生成 `apps/desktop/dist` 并打包精简服务端 `apps/desktop/dist/server.mjs`（桌面端通过 `ELECTRON_RUN_AS_NODE=1` 拉起该 Node 目标 bundle，而非独立单文件二进制）。
5. **单文件交叉编译**：使用 `bun build --compile --minify` 分别编译 `linux-x64`、`linux-arm64`、`windows-x64` 可执行二进制至 `dist/bin/`。

### 5.2 独立发布包结构（`scripts/release.ts`）
每个目标平台生成自包含目录 `dist/release/dev-platform-<target>/`：
```text
dev-platform-linux-x64/
├── platform (或 platform.exe)   # 单文件后端二进制
└── web/
    └── dist/                    # 前端静态构建产物（自动被二进制同级探测加载）
```

### 5.3 运行模式对比

| 运行模式 | 启动方式 | 监听地址 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **开发热重载** | `bun run dev` | `127.0.0.1:8080` + Vite Dev | 本地功能开发与调试 |
| **本机单机运行** | `./platform` | 默认 `127.0.0.1:8080` | 个人本机使用、Electron 桌面端托管 |
| **独立服务端部署** | `./platform --host=0.0.0.0 --port=8080 --data-dir=/var/lib/dev-platform` | `0.0.0.0:8080` | 内网/云端服务器远程浏览器访问 |
| **Electron 桌面端** | Electron 启动 `apps/desktop/dist/main.js` | 本地随机/固定端口 + 可切换远程 URL | 桌面常驻、全局快捷键与独立浮窗 |
