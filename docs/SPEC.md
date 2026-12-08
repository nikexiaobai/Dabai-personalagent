# Dabai Personal Agent · 项目开发规范（SPEC）

> 本文档是本仓库的工程与架构单一规范。所有后续参与开发的 Agent 与开发者在新增模块、定义类型、编写接口或修改界面前，**必须先阅读并严格遵守本文档**。

---

## 1. 项目定位与开发原则

- **定位**：参考 OpenDot 架构打造的个人持续委托 AI 助手（Personal Agent）。
- **技术栈**：
  - 网页端（`ui/web`）：React 19 + Vite + TypeScript + `react-router-dom` + Sass（`.scss`）
  - 移动端（`ui/mobile`）：Expo + React Native + TypeScript（通过 `metro.config.js` 复用 `@dabai/shared`）
  - 后端（`brain`）：Node.js + Hono + TypeScript + Node 24 原生 `node:sqlite`
  - 沙箱适配层（`runner`）：双轨沙箱驱动（E2B Firecracker 云沙箱 + 本地 Docker 兜底），以库的形式被 `brain` 进程内调用
  - 包管理：`pnpm`（根 workspace）
- **演进原则**：
  - **本地桌面网页端优先，小步快跑**：先跑通最简单、干净的最小闭环，再逐阶段叠加能力。
  - **禁止过度设计与提前堆砌**：后端尚未实现的能力（如复杂状态机面板、哈希摘要、记忆控制台等），**不要提前堆到前端界面里制造视觉噪音**。
  - **见名知意**：目录名、文件名、接口名保持直观直白，拒绝空洞黑话。

---

## 2. 目录分层与职责红线

```text
Dabai-personalagent/
├── ui/                   # 所有人机交互层总目录（严禁直接在此根目录放具体端工程！）
│   ├── web/              # 桌面/H5 网页端（React + Vite + Sass）
│   └── mobile/           # 安卓/iOS 原生移动端（Expo + React Native）
├── brain/                # 大脑与保险柜（核心后端，唯一持密钥与数据库）
│   ├── llm/              # 大模型调用底座（流式对话、工具模型、Wire 消息格式），不依赖任何业务子域
│   ├── session/          # 对话流、上下文压缩、任务状态机、心跳锁与定时调度
│   ├── vault/            # 密钥保险柜（含微信 botToken 落盘）、L3 高危参数摘要审批
│   ├── tools/            # Agent 工具箱：内置工具（builtin）、安全守卫（guards）、沙箱驱动入口（providers）、注册表（registry）与标准 MCP Client
│   ├── channels/         # 消息通道：个人微信 Bot（双向收发 + 远程审批）与外推通知（飞书 / Telegram / ntfy / Webhook）
│   ├── memory/           # 三层角色隔离记忆（Trigram 中文检索与定期治理）
│   ├── storage/          # SQLite 数据库表结构与持久化（repos）
│   ├── routes/           # HTTP / SSE 路由（薄层，只做参数校验与转发）
│   └── tests/            # Node 原生自动化测试（全量核心红线覆盖）
├── runner/               # 沙箱适配层（E2B / Docker 驱动库，由 brain 进程内调用）
├── shared/               # 跨端共享类型与协议（包名：@dabai/shared，按领域拆文件）
├── client/               # 跨端共享的 brain HTTP/SSE 客户端（包名：@dabai/client，平台能力由各端注入）
└── docs/                 # 架构设计与工程规范文档
```

### 目录铁律
1. **`ui/` 下必须按端分目录**：网页端代码只能在 `ui/web/` 内；**严禁**把 `package.json`、`src/` 等直接铺在 `ui/` 根目录。
2. **`brain/` 按子域放代码**：会话与流式逻辑放 `brain/session/`，密钥与审批放 `brain/vault/`，工具清单放 `brain/tools/`，记忆放 `brain/memory/`，数据库放 `brain/storage/`。
3. **沙箱内严禁出现密钥**：任何 API Key、OAuth Token、Webhook Secret 只允许存在于 `brain/vault/`（或 `brain/.env`）。`runner/` 自身不读取 `process.env`，所需的沙箱控制面凭证（如 `E2B_API_KEY`）由 `brain` 显式传入，**仅用于向 E2B 控制面申请/连接沙箱，严禁注入沙箱内部环境变量、命令或文件**。
4. **`brain/` 子域依赖方向**：`routes` → `session` → (`tools` / `memory` / `channels`) → (`storage` / `vault` / `llm`)。下层严禁 import 上层；`channels` 需要调用会话能力时，由 `brain/index.ts` 在启动时注入，严禁直接 import `session/runtime.ts`。

---

## 3. 共享类型与协议规范（核心红线）

> **历史教训**：严禁一边建了 `shared/` 目录，一边又在 `ui/web/` 和 `brain/` 里各自重复定义消息、会话、接口类型！

1. **单一事实来源（Single Source of Truth）**：
   - 凡是跨端（`ui/*`、`brain`、`runner`）共用的 TypeScript 类型、API 请求/响应体、SSE 事件载荷、状态枚举、工具调用契约、审批单结构，**必须统一定义在 `shared/` 中**，并通过 `shared/index.ts` 统一导出。
   - 各端统一通过 **`import type { ... } from '@dabai/shared'`** 引入，**禁止在 `ui/web/src/`、`brain/`、`runner/` 中重新声明同名或等价的跨端类型**。
2. **局部类型的边界**：
   - 仅限单个端内部使用的纯局部类型（如某个 React 组件的 `Props`、某个后端函数的内部回调参数），保留在对应文件内部，不要污染 `shared/`。
3. **单向依赖原则**：
   - `shared/` 只能放纯类型、常量和无副作用校验 Schema，**严禁反向依赖** `ui/`、`brain/` 或 `runner/`。
4. **接口调用统一走 `@dabai/client`**：
   - 新增或修改 brain HTTP / SSE 接口时，只在 `client/index.ts` 中实现一次；`ui/web/src/api/chat.ts` 与 `ui/mobile/src/api/client.ts` 只做平台胶水（地址、令牌存储、EventSource 实现）和导出名转发，**严禁在两端各写一份 fetch 逻辑**。
   - `client/` 只依赖全局 `fetch` 与 `@dabai/shared`，严禁引入 DOM / React Native 专属 API。

---

## 4. 跨层通信与安全边界

1. **调用链**：`ui/*` → `brain` →（进程内）`runner` → 沙箱
   - `ui/*` **只能**通过 HTTP / SSE 调用 `brain`（开发期通过 Vite 代理 `/api -> http://127.0.0.1:8787`），严禁直连 `runner` 或数据库。
   - `runner` 只暴露 `SandboxProvider` 接口（ensure / exec / readFile / writeFile / pause / destroy），严禁 import `brain/` 任何模块；真正的隔离边界是沙箱本身（E2B microVM / Docker 容器）。
2. **SSE 流式完整校验**：
   - 会话级流式协议统一为极简 3 事件模型（`AgentEvent`）：`session`（SQLite 完整快照）、`delta`（流式增量片段）、`error`（显式错误）；全局主动提醒与运行态同步走 `GlobalEvent`（`agent_notification` / `approval_requested` / `screen_lease_changed` / `wechat_status_changed` / `tasks_changed` / `agents_changed`）。
   - 前后端均不得把“连接断开”等同于“正常完成”，上游流必须收到显式 `[DONE]` / `finish_reason` 结束标记才算完成。
   - 若服务端启用 `OWNER_TOKEN`，HTTP 请求携带 `Authorization: Bearer <token>`，SSE 订阅通过 `?token=` 透传鉴权。
3. **副作用分级与冻结原则（后续接入工具时强制执行）**：
   - L0 只读 / L1 本地幂等写 / L2 可补偿外部写 / L3 不可逆高危写。
   - L3 高危写入必须参数摘要审批；遇到中途断连导致外部写入结果不明时，必须冻结待人工核对，**严禁盲目自动重试**。

---

## 5. 前端（`ui/web`）约定

- **样式方案**：使用 **Sass（`.scss`）**，**不要重新引入 Tailwind CSS**。
- **路由方案**：使用 `react-router-dom`，会话路由格式为 `/c/:sessionId`。
- **产品形象**：品牌头像固定位于 `ui/web/public/avatar.jpg`，不要随意替换或删除。
- **界面风格**：保持干净、克制、对话优先；新增功能时优先保持主界面清爽。

---

## 6. Agent 改动前后的强制自检清单

每次修改代码后、回复用户前，必须逐项确认：

- [ ] 新增或修改的跨端数据结构是否已放入 `shared/`，并统一从 `@dabai/shared` 引用？是否没有在前端或后端留下重复类型文件？
- [ ] 文件是否放在正确的目录层级（没有直接堆在 `ui/` 根下，没有破坏 `brain/` 各子域边界）？
- [ ] 是否没有违背当前前端技术栈约定（未引入已移除的 Tailwind，保留了现有 Sass 与路由结构）？
- [ ] 是否在仓库根目录执行过 `pnpm check`（依次跑 `brain` 测试、`shared` / `brain` / `runner` / `client` / `ui/mobile` 的 `tsc --noEmit` 与 `ui/web` 的 `tsc -b && vite build`），确保零报错？
- [ ] 修改验证通过后，是否已自动按 `.agents/skills/auto-commit/SKILL.md` 完成本次本地 Git 提交，并在回复中附上 Commit ID？
