# dev_platform v2 (Bun Workspaces Monorepo)

全栈 TypeScript 研发工作台，同时支持**独立服务端部署**与 **Electron 桌面端托管本地服务**，支持 `linux-x64`、`linux-arm64`、`windows-x64` 单文件二进制发布。

## 目录结构

- `packages/shared/`：共享契约与 Zod Schema（`@dev-platform/shared`）
- `apps/server/`：Bun + Hono + `node:sqlite` + Drizzle ORM 后端服务（兼容 Electron Node.js 22+ 运行时）
  - `src/db/`：SQLite WAL、`PRAGMA user_version` 有序迁移、`BlobStore`
  - `src/infra/`：AES-256-GCM 加解密、符号链接感知路径防穿越（`fs-guard.ts`）、跨平台进程树清理（`process-tree.ts`）、gzip 中间件、双运行时兼容层（`runtime.ts`）
  - `src/engines/elicitation.ts`：Pi 与 ACP 共用的人机交互协调器
  - `src/engines/pi/`：原生 `@earendil-works/pi-coding-agent`（`createAgentSession` + `SqlitePiSessionStore`）与 `stream-bridge.ts`
  - `src/engines/acp/`：长驻共享外部 ACP 进程托管（`opencode` / `agy`）与模型探测同步
  - `src/modules/`：16 个业务域模块（`auth`、`events`、`models`、`agents`、`projects`、`sessions`、`chat`、`mcp`、`prompts`、`settings`、`knowledge`、`memory`、`roles`、`groups`、`tasks`、`bot`）
  - `tests/`：`v2_aligned.test.ts`、`hardening_modules.test.ts`、`compress.test.ts`、`p0_p1_fixes.test.ts`
- `apps/web/`：Vue 3.5 + TypeScript + Vite 8 + Pinia 4 + Element Plus + Monaco Editor 三栏工作台 SPA
- `apps/desktop/`：Electron 37 桌面壳（通过 `ELECTRON_RUN_AS_NODE=1` 托管精简 `server.mjs` + 本地 HTTP/SSE/WS 代理）
- `scripts/`：`dev.ts`、`build.ts`、`build-desktop-server.ts`、`release.ts`、`migrate-prompts.ts`

## 常用命令

```bash
# 安装依赖
bun install

# 开发热重载
bun run dev

# 全工作区类型检查（server + web + desktop）
bun run typecheck

# 运行服务端测试套件
bun test

# 构建当前平台（Gate 1 原生依赖门禁 + Gate 2 类型检查 + web + desktop + server 单文件二进制）
bun run build

# 全平台交叉编译与发布包组装
bun run build:all
bun scripts/release.ts

# 服务端自检
bun run self-test
```

## 首次启动与访问

- 默认监听 `http://127.0.0.1:8080`（可通过 `--host` / `--port` 或环境变量 `HOST` / `PORT` 覆盖）。
- 首次访问通过界面初始化管理员密码（`/api/auth/setup`），或通过环境变量 `ADMIN_PASSWORD` 预设。
- 详细架构、API 与开发规范见 `docs/` 目录与 `AGENTS.md`。
