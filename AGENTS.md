# Dabai Personal Agent · Agent 开发必读

在开始任何代码修改、目录调整或功能设计前，**必须先完整阅读 [docs/SPEC.md](./docs/SPEC.md)**。

### 最核心的 5 条红线（违反即返工）
1. **跨端共用类型只能写在 `shared/`**：消息、会话、API 请求/响应、SSE 事件、审批单等跨端类型必须统一放进 `shared/` 并通过 `@dabai/shared` 引入，**严禁在 `ui/web`、`brain`、`runner` 里各写一份重复类型**。
2. **`ui/` 下必须按端分目录**：网页端代码只能在 `ui/web/` 内，严禁把项目文件直接铺在 `ui/` 根目录。
3. **安全隔离**：`runner/` 严禁持有任何明文 API Key / Token，严禁直连数据库；`ui/` 只能通过 HTTP/SSE 与 `brain/` 通信。
4. **尊重当前技术栈与极简原则**：`ui/web` 使用 React + `react-router-dom` + Sass（不要加回 Tailwind）；不要把后端尚未落地的复杂面板提前堆到界面上。
5. **改完代码必须自动 Git 提交**：每次完成代码、样式、配置或文档修改并通过构建/类型检查后，**必须自动按 [.agents/skills/auto-commit/SKILL.md](./.agents/skills/auto-commit/SKILL.md) 执行本地 `git add` + 规范化 `git commit`**，无需等用户手动提醒（只做本地提交，不擅自 push）。
