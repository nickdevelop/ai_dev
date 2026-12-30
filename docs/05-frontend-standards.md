# 前端开发规范

> **技术栈**：Vue 3.5 (`<script setup lang="ts">`) + Pinia 4 + Vue Router 5 + Element Plus 2.14 + Tailwind CSS 3.4 + Monaco Editor 0.58 + Vite 8  
> **更新日期**：2026-12-22

---

## 1. 目录与模块组织规范

前端源码位于 `apps/web/src/`，严格按 **特性域（Feature-Sliced）** 分层，避免跨特性循环引用：

```text
apps/web/src/
├── api/          # 纯 HTTP/SSE 请求封装（禁止直接操作组件 DOM 或弹出 UI）
├── stores/       # Pinia Store（setup 语法，单一数据源）
├── features/     # 按业务域组织的页面与组件（workspace/ chat/ files/ models/ agents/ mcp/ prompts/ projects/ settings/）
├── shared/       # 跨特性复用组件、公共样式（styles/）、桌面桥接（desktop.ts）
├── theme/        # 主题预设与 CSS 变量注入（apply.ts）
├── views/        # 独立顶层视图（如 LoginView.vue）
├── fonts/        # 本地打包字体（Google Sans Code / Noto Sans SC）
├── router.ts     # 统一路由表与鉴权守卫
└── style.css     # 全局设计令牌与基础排版
```

### 命名约定
- **Vue 组件**：`PascalCase.vue`（如 `SessionChatPanel.vue`、`SettingsModal.vue`）。
- **Store / API / 工具模块**：`camelCase.ts`（如 `useSessionsStore` 位于 `stores/sessions.ts`）。
- **测试定位属性**：关键交互元素统一添加 `data-test="kebab-case"`，禁止使用易变样式类做测试定位。

---

## 2. UI 视觉系统与布局铁律

### 2.1 设计令牌（Design Tokens）
所有视觉属性必须引用 `apps/web/src/style.css` 中定义的 CSS 变量，**严禁在组件中硬编码十六进制色值或散落的像素字号**：

- **色彩层**：`--color-bg`（L0 画布）、`--color-surface`（L1 卡片/主面）、`--color-surface-muted`（L2 侧栏/次级面）、`--color-border` / `--color-border-strong`、`--color-text` / `--color-text-muted`、`--color-primary` / `--color-accent`、`--color-success` / `--color-warning` / `--color-danger`。
- **字号阶梯**：`--text-size-10` 至 `--text-size-22`（基于 `rem` 随主题字号缩放并自带可读下限）。
- **紧凑信息密度**：固定 `--space-unit: 4px`、`--control-height: 28px`、`--radius: 3px`、`--page-pad-x: 24px`（数据终端风格：1px 锐利边框、无冗余常驻阴影）。
- **字体栈**：`--font-family` 与 `--font-mono` 均以本地打包的 `Google Sans Code` + `Noto Sans SC` 为首，数字统一启用 `font-variant-numeric: tabular-nums`。**禁止**引入外部 CDN 字体。

### 2.2 视口与滚动约束
1. **禁止双滚动条**：`html, body, #app { height: 100%; margin: 0; }` 与 `body { overflow: hidden; }` 由根壳独占视口；每个功能面板自行管理 `min-height: 0; overflow: auto;`。
2. **水平对齐基准线**：页头、子导航条、列表主体均共享 `--page-pad-x: 24px`，切换页面时标题与内容区不得左右跳动。
3. **三栏工作台与模态设置**：
   - 左栏 `UnifiedLeftNav`（默认 248px，支持 200–320px 拖拽与 `Alt+1` 折叠）。
   - 右栏 `WorkspaceDockPanel` 仅在会话与新建会话路由挂载（支持 `Alt+2` 折叠与最大化）。
   - `/settings/*`、`/models/*`、`/agents/*` 统一以 `SettingsModal` 模态挂载，关闭后回到原工作台路径。

---

## 3. Vue 3 与 Pinia 编码规范

### 3.1 组件编写规范
- 全部采用 `<script setup lang="ts">`，使用 TypeScript 泛型定义 `defineProps<...>()`、`withDefaults(...)` 与 `defineEmits<...>()`。
- **严禁隐式全局依赖**：组件内用到的任何 Store（如 `useAgentsStore`、`useSessionsStore`）或工具函数必须显式 `import`，避免运行时 `ReferenceError`。
- **模板指令完整性**：删除或重构条件分支时，务必检查相邻 `v-else` / `v-else-if` 是否仍有匹配的 `v-if`，防止出现悬空模板指令。
- **样式作用域**：组件私有样式一律使用 `<style scoped>`；跨组件共享的布局样式沉淀到 `apps/web/src/shared/styles/`。

### 3.2 状态管理规范
- 所有 Pinia Store 历史代码主要采用 Options Store 风格（22/23），新增 Store（如 `bot.ts`）推荐优先使用 Setup Store 风格（`defineStore('name', () => { ... })`），避免无谓的全量重写。
- 跨业务纯展示/轻交互组件（如 `BackendIcon.vue`、`BackendTag.vue`、`McpServerChecklist.vue`、`MermaidBlock.vue`、`PlantumlBlock.vue`）允许在 `shared/components/` 中只读消费对应基础 Store（`agents`、`mcp`、`settings`）；`shared/` 中的纯工具模块禁止反向依赖 `stores/`。
- **无头状态保活**：多会话运行态、待审批交互（`interactions`）与标签池（`openTabs`）由 Store 驱动，不得依赖组件挂载状态来维持 SSE 订阅；会话离开 `openTabs` 时统一触发退订与缓存回收。
- **草稿持久化**：用户在会话输入框的未发送内容与代码评论卡片统一通过 `useDraftsStore` 托管，切换项目或标签不丢内容。

### 3.3 `<KeepAlive>` 缓存与弹出层（Drawer / Dialog）规范
中栏 `CenterStage` 使用 `<KeepAlive :max="10">` 缓存高频页面（见 `apps/web/src/features/workspace/AppShell.vue`）。新增或改造多子路由模块、右侧抽屉或全局弹窗时必须遵守以下三条铁律：

1. **`<KeepAlive>` 路由归并规则**：同一业务模块下的多个子路由（如列表页与详情页）必须在 `AppShell.vue` 的 `routeViewKey` 中归并到同一个常量 key（例如 `mcp-workbench`、`knowledge-workbench`、`tasks-workbench`、`org-workbench`、`chat-workbench`），防止切换子路由时残留多个并行存活的组件实例。
2. **失活态禁止弹出 `append-to-body` 覆盖层**：位于 `<KeepAlive>` 内的 `el-drawer` / `el-dialog` 若启用了 `append-to-body` 且绑定了 Pinia Store 的开关状态，必须维护本地 `isActive`（默认 `true`，在 `onActivated` 置 `true`、`onDeactivated` 置 `false`），并使用 `:model-value="isActive && store.xxxOpen"`，杜绝失活实例并发弹出导致多层 `.el-overlay` 遮罩叠加。
3. **抽屉全局样式统一位置**：需要覆盖 Element Plus `.el-drawer` 容器或 `.el-drawer__body`（如全高、零内边距、左边框、`max-width: 100vw`）时，样式必须集中写在 `apps/web/src/theme/element-tokens.css`（因为 `append-to-body` 节点不在组件 `<style scoped>` 作用域内），并在对应抽屉组件顶部用注释标明该样式依赖；复用现有组件前须先检索其 class 全局引用与 props 定义。

---

## 4. API 调用与实时流规范

- 所有请求必须通过 `apps/web/src/api/client.ts`（`get` / `mutate`）发起，自动携带 `credentials: 'include'` 与 `X-CSRF-Token`，并统一处理 `401` 跳转登录页。
- 禁止在组件内直接散建多个 `EventSource` 连接；实时事件统一通过 `apps/web/src/api/events.ts` 接入单连接 SSE 总线（`SharedWorker` / 降级 `EventSource`）。
- 外部 Markdown / HTML 渲染（`marked`）在插入 `v-html` 前必须经 `dompurify` 消毒；预览项目 HTML 产物时必须通过服务端签发的 `preview-ticket` 在受控容器/iframe 中加载。

---

## 5. 依赖管理与构建验证

- **禁止引入未使用的测试/DOM 重依赖**（如 `jsdom` 等会导致跨镜像安装失败或拖慢安装的包）。
- 修改前端代码后，提交前必须执行生产构建验证：
  ```bash
  bun run build
  ```
  确保 Vite 打包零报错、无未解析模块或模板编译错误。
