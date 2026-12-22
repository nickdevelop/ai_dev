# dev_platform v2 (Bun Full-Stack TypeScript Monorepo)

> 当前进度：**Phase 1 ~ Phase 4 全阶段已完成并通过全栈构建、类型检查、13 组自动化测试与三平台零依赖发布验证**。

## 目录结构

- `packages/shared/`：前后端共享 Zod Schema 与 SSE 事件协议（`auth`、`config`、`project`、`mcp`、`session`、`events`）
- `apps/server/`：Bun + Hono + `bun:sqlite` + Drizzle ORM 后端服务
  - `src/db/`：SQLite WAL Schema v1、`FTS5` 全文检索索引、`BlobStore`（>64KB 工具输出自动落盘）
  - `src/infra/`：AES-256-GCM 密钥加解密、路径穿越防护、跨平台进程树清理（`killProcessTree`）
  - `src/engines/pi/`：内置 Pi SDK 引擎（`pi-chat` / `pi-code`）、8 个轻量编码工具、MCP 桥接、双层 `AGENTS.md` 与三层 Skills 加载器
  - `src/engines/acp/`：基于 `@agentclientprotocol/sdk` 的外部 ACP 引擎（`opencode` / `agy`）与原生 `Elicitation` 表单双向转换
  - `src/modules/`：`auth`、`config`、`projects`、`mcp`、`sessions`、`chat`（SSE 实时流/中断/表单挂起恢复）、`skills`
  - `tests/phase2.test.ts`、`phase3.test.ts`、`phase4.test.ts`：覆盖后端底座、双引擎、前端静态托管与桌面 Sidecar 的 13 组集成测试
- `apps/web/`：精简改版后的 Vue 3 + TypeScript + Vite 三栏极简工作台（移除 `xterm` 与废弃模块，直接复用 `@dev-platform/shared`）
- `apps/desktop/`：精简版 Electron 34 桌面壳（移除终端窗口与 PTY IPC，集成 Bun 单文件 Sidecar 与远程连接分区隔离）
- `scripts/dev.ts`、`scripts/build.ts`、`scripts/release.ts`：开发启动、零 `.node`/`.wasm` 门禁三平台构建与独立服务端发布包组装脚本

## 快速运行与发布

```bash
bun install --ignore-scripts
bun scripts/build.ts --target=all
./node_modules/.bin/tsc --noEmit -p apps/server/tsconfig.json
./node_modules/.bin/tsc --noEmit -p apps/desktop/tsconfig.json
bun test --timeout 10000
bun scripts/release.ts
./dist/release/dev-platform-linux-x64/platform --self-test
```
