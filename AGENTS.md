# AGENTS.md — dev_platform AI Agent 开发规范

本文件为在 `dev_platform` 仓库中协作开发的 AI 编程助手（Pi / OpenCode / AGY / Claude Code 等）提供权威上下文、硬性架构红线与开发工作流。修改代码前请先阅读本文件与 `docs/` 下相关文档。

---

## 1. 项目概览

`dev_platform` 是全栈 TypeScript 研发工作台（从原 Go + Vue 3 + Electron 架构迁移至 **Bun Workspaces Monorepo**），同时支持**独立服务端部署**与 **Electron 桌面端托管本地服务**，并支持跨平台单文件二进制发布（`linux-x64`、`linux-arm64`、`windows-x64`）。

### 核心技术栈
- **运行时与包管理**：Bun `1.5+`（内置 `Bun.serve`、`Bun.spawn`、`Bun.password`、`bun build --compile`），并兼容 Electron 内置 Node.js 22+ 运行时（`ELECTRON_RUN_AS_NODE=1`）
- **后端（`apps/server`）**：Hono `5.x` + Drizzle ORM `0.45.x` + `node:sqlite`（SQLite WAL）+ Zod `3.25.x` + `croner` + `@tencent-weclaw/weclaw-channel-sdk`
- **AI 引擎（`apps/server/src/engines/`）**：
  - 内置引擎（`builtin`）：`@earendil-works/pi-coding-agent@1.11.0`（`pi-code` 原生 `createAgentSession`）+ `@earendil-works/pi-agent-core@1.11.0` + `@earendil-works/pi-ai@1.11.0` + `@earendil-works/pi-mcp@1.11.0`
  - 外部 Agent 引擎（`opencode` / `agy`）：`@agentclientprotocol/sdk@2.15.0`（ACP NDJSON over stdio）
- **前端（`apps/web`）**：Vue `3.5` + TypeScript `5.9` + Vite `8` + Pinia `4` + Vue Router `5` + Element Plus `2.14` + Tailwind CSS `3.4` + Monaco Editor `0.58`
- **桌面端（`apps/desktop`）**：Electron `34.3`
- **共享契约（`packages/shared`）**：`@dev-platform/shared`（Zod schema 与事件/DTO 类型）

### 仓库目录结构
```text
.
├── AGENTS.md                 # 本文件
├── docs/                     # 完整项目文档（需求/架构/设计/API/规范/进度）
├── packages/shared/          # 前后端共享类型与 SSE 事件契约
├── apps/
│   ├── server/               # Bun + Hono 后端服务与静态前端托管
│   │   ├── src/db/           # SQLite WAL 初始化、Schema、BlobStore
│   │   ├── src/engines/      # Pi SDK 引擎（pi/）与 ACP 引擎（acp/）
│   │   ├── src/infra/        # 加密（AES-256-GCM）、路径防穿越、进程树清理
│   │   ├── src/modules/      # 按业务域划分的 routes.ts + service.ts
│   │   └── tests/            # 端到端集成测试（v2_aligned.test.ts）
│   ├── web/                  # Vue 3 SPA 前端工作台
│   │   └── src/              # api/ stores/ features/ shared/ theme/ views/
│   └── desktop/              # Electron 桌面外壳（托管本地 server 进程）
└── scripts/                  # dev.ts / build.ts / release.ts
```

---

## 2. 不可违背的架构红线（Hard Invariants）

1. **零 `.node` 运行时插件门禁 + 受控 `.wasm` 白名单**
   - `apps/server` 运行时依赖中**严禁**引入任何必需的 `.node` 原生插件（如 `better-sqlite3`）。
   - `scripts/build.ts` 的 Gate 1 会强制扫描 `node_modules`，一旦命中非白名单 `.node`/`.wasm` 将直接阻断构建；当前显式白名单包括构建期前端/Electron 工具链、文本渠道未加载的 `optionalDependencies`（`silk-wasm`），以及 `@earendil-works/pi-coding-agent` 所需的跨平台 `.wasm`（`quickjs-wasi`、`@silvia-odwyer/photon-node`）与服务端未加载的 `@earendil-works/pi-coding-agent/examples`、`@earendil-works/pi-tui/native`。
   - Gate 2 会强制执行全工作区 `bun run typecheck`（`server` + `web` + `desktop`）。
   - 数据库统一使用 Node/Bun 共同内置的 `node:sqlite`（`DatabaseSync`），密码哈希在 Bun 下使用 `Bun.password`（Argon2id）、Electron Node 下使用 `node:crypto` `scrypt`，加密统一使用 `node:crypto`（AES-256-GCM）。

2. **Pi SDK 工具、会话与系统提示词契约**
   - `@earendil-works/pi-ai` 的 `SystemMessage` 通过 `toolsAdded` / `toolsRemoved` 与 `sections` 表达工具与系统提示词变更，**绝不能**读取 `msg.tools`。
   - 在 `apps/server/src/engines/pi/stream-bridge.ts`（`pi-chat` 与测试 mock `fetcher` 使用）中必须通过 `getCurrentSystemPrompt(context.messages)` 与 `getCurrentTools(context.messages)` 提取最终提示词与工具列表。
   - `pi-code` 模式直接使用 `@earendil-works/pi-coding-agent` 原生 `createAgentSession`（原生系统提示词、默认 4 工具 `read`/`bash`/`edit`/`write`、`thinkingLevel` 默认 `medium`、`ModelRuntime` + `InMemoryCredentialStore`）；会话真相源通过 `SessionManager.inMemory(..., entries)` 与 `SqlitePiSessionStore` 持久化到 SQLite `pi_session_entries` 表（不写 `~/.pi`），平台内置与聚合 MCP 工具通过 `customTools` 进程内注入。

3. **安全与隔离红线**
   - **密码持久化**：服务端密码使用 Argon2id 哈希持久化存储在 SQLite `app_configs`（`auth.password_hash`），首次访问通过 `/api/auth/setup` 初始化，后续通过 `/api/auth/login` 验证。
   - **Cookie + CSRF**：所有写接口（`POST`/`PUT`/`PATCH`/`DELETE`）必须携带有效 Session Cookie 与 `X-CSRF-Token` 请求头（`/api/auth/setup`、`/api/auth/login` 除外）。
   - **路径防穿越**：所有文件读写、删除、上传、Diff 操作必须经过 `apps/server/src/infra/fs-guard.ts` 的 `resolveSafeProjectPath`。
   - **密钥加密**：模型 API Key、MCP 环境变量与请求头必须通过 `SecretCipher`（AES-256-GCM）加密落盘，绝不向前端明文回传。

4. **前端 UI 与布局规范红线**
   - 保持 3 栏紧凑工作台结构（`UnifiedLeftNav` + `CenterStage` + `WorkspaceDockPanel`）与 `SettingsModal` 弹窗架构。
   - 所有颜色、字号、间距、圆角必须使用 `apps/web/src/style.css` 中定义的 CSS 变量（`--color-*`、`--text-size-*`、`--radius`、`--page-pad-x: 24px`），禁止硬编码色值或破坏无双滚动条约束（`body { overflow: hidden }`）。
   - 字体使用内置本地字体栈（`Google Sans Code` + `Noto Sans SC`），禁止外链 Google Fonts。
   - 设置中心已移除旧自研 Agent 的「引擎与插件」模块，请勿重新引入。

5. **外部 Agent（ACP）协议规范**
   - `opencode` 启动参数为 `["acp"]`；`agy` 启动参数为 `["acp", "--stdio"]`，且调用 `agy` 前必须执行 `ensureAgyWorkspaceTrusted(cwd)`。
   - 模型目录同步通过真实 ACP `initialize` + `session/new` 探测 `configOptions` 并持久化到 `agent_models` 表。

---

## 3. 常用开发与验证命令

```bash
# 安装依赖
bun install

# 启动前后端热重载开发环境
bun run dev

# 全工作区类型检查（server + web + desktop）
bun run typecheck

# 运行端到端集成测试（修改后端或引擎后必跑）
bun test apps/server/tests/v2_aligned.test.ts

# 构建当前平台产物（前端 SPA + 桌面端 TS + 后端单文件二进制）
bun run build

# 全平台交叉编译（linux-x64 / linux-arm64 / windows-x64）
bun run build:all

# 组装独立发布包（dist/release/dev-platform-<target>/，含二进制与 web/dist）
bun scripts/release.ts

# 服务端自检（验证健康检查、WAL 模式、CSRF、Agent 注册表）
bun run self-test
```

---

## 4. 代码修改检查清单

在提交或交付任何变更前，请逐项确认：
- [ ] 是否引入了新的 `.node`/`.wasm` 依赖？（通过 `bun scripts/build.ts` Gate 1 验证）
- [ ] 新增/修改 API 是否同步更新了 `docs/04-api.md`、前端 `apps/web/src/api/*.ts` 与 CSRF 校验逻辑？
- [ ] 数据库表结构变更是否在 `apps/server/src/db/schema.ts` 与 `apps/server/src/db/index.ts`（`CREATE TABLE IF NOT EXISTS`）保持同步？
- [ ] 新增前端组件/Store 是否存在未导入变量或悬空模板指令（`v-else` 无对应 `v-if`）？
- [ ] `bun test apps/server/tests/v2_aligned.test.ts` 与 `bun scripts/build.ts --target=current` 全部通过？

---

## 5. 文档导航

- 需求与功能边界：`docs/01-requirements.md`
- 总体技术架构：`docs/02-architecture.md`
- 核心模块详细设计：`docs/03-design.md`
- 全量 API 接口设计：`docs/04-api.md`
- 前端开发规范：`docs/05-frontend-standards.md`
- 后端开发规范：`docs/06-backend-standards.md`
- 执行计划与实施进度：`docs/07-execution-plan.md`
