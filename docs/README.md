# dev_platform 项目文档中心

本目录包含 `dev_platform`（Bun Workspaces 全栈 TypeScript 架构）的完整工程文档，所有内容均与当前仓库代码实现保持一致。

## 文档索引

| 序号 | 文档 | 适用对象 | 核心内容 |
| :--- | :--- | :--- | :--- |
| 0 | [AGENTS.md](../AGENTS.md) | AI 编程助手 / 协作者 | 仓库概览、不可违背的架构红线、构建测试命令、交付检查清单 |
| 1 | [01-requirements.md](./01-requirements.md) | 产品 / 研发 | 产品定位、部署形态、核心功能需求、一期裁剪范围与非功能需求 |
| 2 | [02-architecture.md](./02-architecture.md) | 架构师 / 全栈研发 | Monorepo 拓扑、系统分层、双引擎架构（Pi SDK + ACP）、部署与打包架构 |
| 3 | [03-design.md](./03-design.md) | 核心研发 | SQLite WAL Schema、认证加密、Pi 引擎与工具桥接、ACP 交互协调、SSE 总线、前端状态池 |
| 4 | [04-api.md](./04-api.md) | 前后端研发 / 联调 | 认证与 CSRF 协议、统一错误格式、12 组 REST & SSE 接口全量清单 |
| 5 | [05-frontend-standards.md](./05-frontend-standards.md) | 前端研发 | Vue 3 + Pinia 工程规范、设计令牌、布局铁律、无头状态池与组件约定 |
| 6 | [06-backend-standards.md](./06-backend-standards.md) | 后端研发 | Bun + Hono + Drizzle 编码规范、零原生依赖门禁、安全防线、测试与构建规范 |
| 7 | [07-execution-plan.md](./07-execution-plan.md) | 项目管理 / 研发 | Phase 0–5 迁移路线、已完成里程碑、已修复问题记录与后续演进 Backlog |
| 8 | [08-employee-mcp-design.md](./08-employee-mcp-design.md) | 全栈研发 | AI 员工 MCP 能力、多标签动态注入、会话作用域网关与只读子会话面板设计 |

## 文档维护约定

- 接口路由或 DTO 变更时，同步更新 `04-api.md`。
- 数据库表结构、AI 引擎或安全机制变更时，同步更新 `03-design.md` 与根目录 `AGENTS.md`。
- 完成阶段性迭代或关键缺陷修复后，在 `07-execution-plan.md` 中更新进度与变更记录。
