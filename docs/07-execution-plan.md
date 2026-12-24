# 执行计划与实施进度文档

> **项目**：`dev_platform` v2（Go -> Bun 全栈 TypeScript 架构迁移与体验对齐）  
> **当前版本**：`2.0.0-alpha.3`（全栈能力齐备，完成 P0/P1 架构审查收敛治理）  
> **更新日期**：2026-12-24

---

## 1. 阶段实施路线与当前进度

| 阶段 | 核心目标 | 状态 | 关键产出与验证结果 |
| :--- | :--- | :--- | :--- |
| **Phase 0：骨架与门禁** | 建立 Bun Workspaces Monorepo、零原生插件门禁、SQLite WAL + Drizzle 基础层 | ✅ 已完成 | `packages/shared`、`apps/server`、`apps/web`、`apps/desktop` 目录与 `scripts/build.ts` 门禁通过 |
| **Phase 1：认证与核心治理** | 密码持久化（Argon2id）、Cookie + CSRF、模型服务 CRUD/测试、MCP 中心、提示词库、设置中心 | ✅ 已完成 | 密码重启持久化、AES-256-GCM 密钥加密、远程模型拉取与连通性测试通过 |
| **Phase 2：双 AI 引擎与总线** | 内置 Pi SDK 引擎、外部 ACP 引擎（`opencode`/`agy`）、人机交互审批、统一 SSE Event Bus | ✅ 已完成 | ACP NDJSON 模型探测同步与执行闭环、单连接多频道 SSE 快照与推流通过 |
| **Phase 3：工作台与工程能力** | 项目注册/文件树/全文检索/Monaco/Diff、Git 状态/提交/分支/Worktree、纯对话与分组 | ✅ 已完成 | 全套文件与 Git/Worktree API、纯对话与无头标签池保活打通 |
| **Phase 4：UI 对齐、裁剪与打包** | 完整对齐重构前 v4 三栏 UI 与工作流；静态前端托管；三平台单文件交叉编译与发布包组装 | ✅ 已完成 | `linux-x64`、`linux-arm64`、`windows-x64` 独立发布包（二进制 + `web/dist`）就绪 |
| **Phase 6：架构审查与 P0/P1 收敛** | 修复频道冲突、MCP fail-closed、路径与鉴权安全边界、进程组清理、内存 TTL、循环依赖、死资产清理、DB 版本迁移与文档对齐 | ✅ 已完成 | 拆分 `flow_runs` 频道；统一 `realpathSync` 路径守卫与 `session.csrfToken`；下线 `coder_plugins`/`messages_fts`/`/settings/engines*`；新增 `p0_p1_fixes.test.ts` 回归套件 |

---

## 2. 近期关键问题修复记录

| 日期 | 问题描述 | 根因 | 解决方案 |
| :--- | :--- | :--- | :--- |
| 2026-12-21 | `bun run build` 启动 `platform` 后仅显示后端接口，无界面输出 | 单文件二进制未自动附带并加载 `apps/web/dist` 静态产物 | `index.ts` 增加 `web/dist` 多路径自动探测与 SPA Fallback；新增 `scripts/release.ts` 组装含 `web/dist` 的独立发布目录 |
| 2026-12-21 | 服务端默认绑定 `127.0.0.1` 及密码是否持久化确认 | 安全默认仅监听本机回环；密码通过 `app_configs` 存 Argon2id 哈希 | 支持 `--host=0.0.0.0` / `HOST` 切换服务端监听；完善首次 `/api/auth/setup` 与重启持久化验证 |
| 2026-12-21 | 外部 Agent（`opencode` / `agy`）模型同步与执行不通 | 缺少完整 ACP 参数对齐、AGY 工作区信任注入与 `configOptions` 探测 | 对齐 `opencode acp` / `agy acp --stdio`、`ensureAgyWorkspaceTrusted` 与真实 ACP 探测同步 |
| 2026-12-22 | `bun install` 下载 `@asamuzakjp/dom-selector@10.0.10` 报 404 | `apps/web` 中残留未使用的 `jsdom`/`vitest`/`@vue/test-utils` 传递依赖 | 移除未使用的测试依赖并重新生成干净的 `bun.lock` |
| 2026-12-22 | 新建会话页面报 `ReferenceError: useAgentsStore is not defined` | 3 个聊天组件遗漏 `useAgentsStore` 导入且 `SessionChatPanel.vue` 存在悬空 `v-else` | 补齐缺失导入并清理悬空模板指令 |
| 2026-12-22 | Pi 内置助手会话提示「没有可用工具」；设置残留旧「引擎与插件」；需恢复 Pi 默认提示词与工具 | `stream-bridge.ts` 读取了不存在的 `msg.tools`（`@earendil-works/pi-ai` 使用 `toolsAdded`/`toolsRemoved`）；旧引擎设置未下线 | 改用 `getCurrentSystemPrompt` / `getCurrentTools`；新增 `system-prompt.ts` 并对齐 `read`/`bash`/`edit`/`write` 4 工具；移除设置中心「引擎与插件」模块 |

---

## 3. 当前验证基线

截至 2026-12-22，以下验证项已全部通过：
- **后端原生依赖门禁**：`0` 个 `.node` / `0` 个 `.wasm` 服务端运行时依赖。
- **端到端集成测试**：`bun test apps/server/tests/v2_aligned.test.ts` — **6 pass, 0 fail（59 expect() calls）**，覆盖：
  1. 认证初始化、重启持久化与 Cookie + CSRF 拦截；
  2. 模型服务 CRUD、远程 `/models` 拉取、实时 `/api/models/test` 与内置模型联动；
  3. 外部 Agent（`agy`/`opencode`）ACP 参数、模型探测同步、单模型启停与真实 ACP 会话执行；
  4. 内置 Pi SDK 会话、纯对话、对话分组与统一 SSE Event Bus 快照；
  5. 目录浏览、文件读写、Git status/stage/commit、MCP 总览、提示词库与静态前端托管；
  6. `PiEngine`（`pi-code`）经真实 HTTP `createProviderStreamFn` 下发 Pi 默认系统提示词与 4 个默认工具并完成 `read` 工具调用闭环。
- **全平台构建与发布包**：`bun scripts/build.ts --target=all` 与 `bun scripts/release.ts` 全量通过，产出 `linux-x64`、`linux-arm64`、`windows-x64` 三套独立运行包。

---

## 4. 后续迭代计划（Backlog）

| 优先级 | 事项 | 说明 |
| :--- | :--- | :--- |
| **P1** | Pi 内置 Agent 系统提示词渐进调优 | 基于当前恢复的 Pi 默认系统提示词，结合真实编码会话反馈通过 `<addendum>` 或项目级 `AGENTS.md` 逐步微调 |
| **P1** | Pi 内置 Agent 挂载平台 MCP 工具 | 利用已安装的 `@earendil-works/pi-mcp`，将 MCP 中心已启用的外部工具动态注入 `pi-code` / `pi-chat` 会话工具集 |
| **P2** | Electron 桌面端打包流水线验证 | 结合 `apps/desktop/electron-builder.yml` 在真实 macOS / Windows 宿主环境验证安装包签名与自动更新 |
| **P2** | 清理历史兼容残留 | 确认无外部旧客户端调用后，择机下线后端 `coder_plugins` 兼容表及 `/api/settings/engines*` 历史路由 |
| **P3** | 前端端到端自动化（Playwright） | 完善 `apps/web/scripts/run-e2e.mjs`，覆盖登录、新建会话、文件编辑与设置中心的关键路径回归 |
