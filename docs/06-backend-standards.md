# 后端开发规范

> **技术栈**：Bun `1.5+`（兼容 Electron 内置 Node.js 22+）+ TypeScript `5.9` + Hono `5.0` + Drizzle ORM `0.45` + `node:sqlite` + Zod `3.25`  
> **更新日期**：2026-12-24

---

## 1. 核心架构红线

### 1.1 零 `.node` 插件门禁 + 受控 `.wasm` 白名单
`apps/server` 必须可被 `bun build --compile` 交叉编译为 `linux-x64`、`linux-arm64`、`windows-x64` 单文件可执行程序：
- **禁止**在 `apps/server` 或 `packages/shared` 中引入任何必需的 `.node` 原生模块（如 `better-sqlite3`、`bcrypt`）。
- 跨平台 `.wasm` 仅允许 `scripts/build.ts` Gate 1 显式白名单中的依赖（`@earendil-works/pi-coding-agent` 所需的 `quickjs-wasi`、`@silvia-odwyer/photon-node`，以及未加载的可选语音依赖 `silk-wasm` 等），保持与 `AGENTS.md` 一致。
- 优先使用 Bun/Node 内置能力与兼容层（`infra/runtime.ts`）：
  - SQLite -> `node:sqlite`（`DatabaseSync`）
  - 密码哈希 -> `Bun.password`（Argon2id，Electron Node 下使用 `node:crypto` `scrypt`）
  - 加密解密 -> `node:crypto`（AES-256-GCM）
  - 子进程管理 -> `spawnCompat` + `infra/process-tree.ts`
- `scripts/build.ts` 的 Gate 1（原生依赖扫描）与 Gate 2（`bun run typecheck`）会在每次构建前自动执行，违反门禁将直接失败。

### 1.2 应用可测试与无全局状态
- 所有依赖实例化必须收口在 `apps/server/src/app.ts` 的 `createApp(options)` 中，禁止模块顶层隐式打开数据库或绑定端口。
- 涉及外部网络或模型调用的模块必须支持注入 `fetcher` 或 `customStreamFn`，确保集成测试可在离线沙盒中完整执行。

---

## 2. 模块组织与编码规范

### 2.1 领域模块目录结构
每个业务模块位于 `apps/server/src/modules/<domain>/`，遵循清晰职责划分：
- **`routes.ts`**：仅负责 Hono 路由定义、请求体/查询参数解析（Zod 或显式校验）、调用 Service 与返回规范 JSON/状态码。
- **`service.ts`**：承载核心业务逻辑、数据库事务、引擎调度与事件总线发布，不直接依赖 Hono `Context`。

### 2.2 数据库与 Schema 规范
- 表结构定义统一集中在 `apps/server/src/db/schema.ts`（Drizzle `sqliteTable`），并在 `apps/server/src/db/index.ts` 的 `INIT_SQL` 与基于 `PRAGMA user_version` 的 `DB_MIGRATIONS` 数组中同步维护幂等建表/升级脚本。
- 所有时间字段统一采用 ISO-8601 UTC 字符串（`new Date().toISOString()`）。
- 存在父子级联关系的表必须声明 `.references(() => parent.id, { onDelete: "cascade" })`。

### 2.3 错误处理与 HTTP 状态码
- 路由层统一捕获业务异常并映射为 `{ code, detail }` 格式（借助 `apps/server/src/infra/http.ts`）；禁止向客户端泄露原始堆栈或敏感路径/密钥。
- 参数校验失败返回 `400`，未登录返回 `401`，CSRF 不匹配返回 `403`，资源不存在返回 `404`，唯一键冲突返回 `409`。

---

## 3. 安全开发规范

1. **默认安全监听**：服务端默认绑定 `127.0.0.1:8080`，仅当显式传入 `--host=0.0.0.0` 或 `HOST=0.0.0.0` 时对外网/局域网暴露。
2. **路径穿越防护**：任何接收用户路径参数的写/删/上传/预览/知识库/静态 SPA fallback 接口**必须**调用 `resolveSafeProjectPath(root, userPath)`（包含 `realpathSync` 符号链接逃逸校验）。只读文件查看/下载接口（`GET /files/content`、`GET /files/raw`、`GET /files/download`）调用 `resolveSafeReadablePath(root, userPath)`：绝对路径允许只读访问，相对路径仍严格经 `resolveSafeProjectPath` 校验（越界返回 `403 path_escapes_project_root`）。
3. **凭据加密落盘与 fail-closed**：API Key、MCP `env`/`headers` 及网关 Token 必须经 `SecretCipher.encrypt()` 加密后入库；接口响应中只返回 `hasKey: boolean` 或 `secretRef`。MCP 网关（`/mcp`）在密钥解密失败或未配置有效 Token 时必须 fail-closed 拒绝请求。
4. **子进程生命周期管理**：所有通过 `spawnCompat` 启动的长生命周期外部命令（如 ACP Agent 与模型探测）在 Unix 下必须传入 `detached: true` 并绑定超时计时器与 `AbortSignal`，超时或中断时调用 `killProcessTree(pid)` 清理整棵进程树。

---

## 4. AI 引擎开发规范

### 4.1 Pi SDK 引擎（`apps/server/src/engines/pi/`）
- 在 `stream-bridge.ts` 中必须使用 `@earendil-works/pi-ai` 导出的 `getCurrentSystemPrompt` 与 `getCurrentTools` 解析 `TranscriptContext`，禁止手工遍历 `msg.tools`。
- `pi-code` 模式直接使用 `@earendil-works/pi-coding-agent` 原生 `createAgentSession`（默认 4 工具 `read`、`bash`、`edit`、`write` 与原生系统提示词），会话条目通过 `SqlitePiSessionStore` 写入 `pi_session_entries`，平台与 MCP 工具通过 `customTools` 注入。
- 工具输出严格遵守头部/尾部截断上限（2000 行 / 50KB），防止大文件或长日志撑爆模型上下文。

### 4.2 ACP 外部 Agent 引擎（`apps/server/src/engines/acp/`）
- 新增外部 ACP 后端时，统一在 `adapters.ts` 的 `ACP_ADAPTERS` 中注册标准规格（`id`, `label`, `shortName`, `color`, `order`, `defaultCommand`, `acpArgs`）。
- 所有 ACP 挂起交互（权限/表单）必须注册到 `InteractionCoordinator` 并绑定会话 `AbortSignal`，确保会话取消时零内存泄漏。

---

## 5. 测试与交付规范

- 新增或修改任何后端接口、引擎行为或安全逻辑，必须在 `apps/server/tests/v2_aligned.test.ts`（或同目录测试文件）补充自动化回归测试。
- 涉及 Pi SDK 的测试需同时覆盖**真实 HTTP 桥接路径**（通过注入 `fetcher` 断言实际发往模型的 `tools` 与 `messages` 负载），避免仅靠 `customStreamFn` 掩盖协议桥接缺陷。
- 交付前必跑验证命令：
  ```bash
  bun run typecheck
  bun test apps/server/tests/v2_aligned.test.ts
  bun run build:all
  bun scripts/release.ts
  ```
