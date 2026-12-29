# Dabai Personal Agent — V0 工程规范（SPEC）

> **版本定位**：V0 极简模块化全栈 TypeScript 版本  
> **架构图**：见同目录 [architecture.html](./architecture.html)（浏览器直接打开即可交互查看）  
> **核心理念**：逻辑极简、目录规整、单进程零数据库起步、按痛点平滑演进

---

## 1. 目标与边界

### 1.1 V0 要做的 4 件事（最小每日闭环）
1. **流式对话交互**：Web 单页聊天窗口，通过单通道 SSE 实时输出回复与工具执行过程。
2. **基础工具原语**：仅内置 3 类高复用原语（`read_file` / `write_file`、`run_bash`、`web_fetch`），复杂任务优先通过写脚本与按需技能完成。
3. **人机共编记忆与渐进式 Skills**：
   - 全局记忆存放于 `data/MEMORY.md`，Agent 与人类均可直接编辑，即时生效；
   - 技能存放于 `data/skills/*/SKILL.md`，平时仅注入「名称 + 一句话简介」，需要时由模型自行调 `read_file` 读取全文。
4. **轻量人工确认护栏（HITL）**：将工具划为 `auto`（只读直接执行）与 `confirm`（写覆盖/执行命令前在气泡内确认，超时自动拒绝）。

### 1.2 V0 坚决不做清单（避免过早复杂度）
- 不拆 6 包重型 Monorepo（不建 `@dabai/shared` / `@dabai/client` / `@dabai/runner` 跨包联动）。
- 不引入 SQLite 10 表 Schema、FTS5 全文索引、版本乐观锁 CAS、分布式 `fencing_token` 租约与检查点重放状态机。
- 不实现审批参数 SHA-256 冻结表、E2B/Docker 云微虚机沙箱、macOS `IOHIDSystem` 屏幕租约与截图即焚。
- 不在 V0 编写移动端业务代码（`frontend/mobile/` 仅保留目录占位）与多渠道/多 Agent 编排。

---

## 2. 全栈 TypeScript 目录规范

全项目统一使用 **TypeScript（`strict: true`）**，显式区分前后端目录，后端按业务域独立建子目录，运行期数据与代码彻底隔离：

```text
Dabai-personalagent/
├── backend/                      # 独立后端工程（Node.js 22+ · Express · TypeScript）
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.check.json       # 源码与测试的类型检查
│   ├── test/                     # 本地接口、存储、模型流与工具测试
│   └── src/
│       ├── index.ts              # 进程入口：加载 config、装配 app 并监听端口
│       ├── config/
│       │   ├── env.ts            # 加载与校验环境变量
│       │   └── data-path.ts      # 检查数据目录和普通文件
│       ├── server/
│       │   ├── app.ts            # Express 应用、本机来源检查、/health 与错误处理
│       │   ├── api.ts            # /api 路由、请求校验和会话互斥
│       │   └── chat.ts           # SSE 发送与断连取消
│       ├── agent/
│       │   ├── loop.ts           # 核心 ReAct 执行循环（MAX_STEPS = 12）
│       │   ├── prompt.ts         # System Prompt 拼装（注入 MEMORY.md 与 SKILL 简介）
│       │   └── trace.ts          # 轻量链路追踪（每轮 traceId + 耗时/参数/返回值落盘 JSONL）
│       ├── llm/
│       │   └── client.ts         # OpenAI 兼容 Chat Completions 流式调用与 tool_calls 解析
│       ├── tools/
│       │   ├── index.ts          # 注册与分发工具
│       │   ├── files.ts          # 工作区文件读写与路径检查
│       │   ├── web.ts            # 公网 HTTP(S) 请求
│       │   ├── shell.ts          # 本机 Bash
│       │   ├── output.ts         # 工具输出截断
│       │   └── confirm.ts        # 内存 Map<id, resolve> 确认挂起与超时自动拒绝
│       ├── memory/
│       │   └── loader.ts         # 读写 data/MEMORY.md，扫描 data/skills/*/SKILL.md 简介目录
│       ├── store/
│       │   └── jsonl.ts          # 会话列表管理与 data/sessions/<id>.jsonl 追加读写
│       └── types/
│           └── index.ts          # 后端共享 TS 类型契约（无运行时依赖）
├── frontend/                     # 独立前端容器（双端显式目录）
│   ├── web/                      # V0 实现：Web 单页应用（Vite + React + TypeScript）
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vite.config.ts
│   │   ├── index.html
│   │   ├── public/               # 3 张大白头像素材（avatar.jpg / avatar-classic.jpg / avatar-stare.png）
│   │   └── src/
│   │       ├── main.tsx                # React 挂载入口
│   │       ├── App.tsx                 # 顶层工作台布局编排（配 App.module.css）
│   │       ├── types/
│   │       │   └── agent.ts            # 对齐后端契约的前端 TS 类型与运行时模型
│   │       ├── api/
│   │       │   ├── config.ts           # API 基址配置（默认走同源代理 /api）
│   │       │   ├── client.ts           # LiveApiClient：HTTP REST 与 SSE 单通道解析
│   │       │   └── service.ts          # 领域服务与消息映射层
│   │       ├── hooks/
│   │       │   ├── useWorkspace.ts     # 会话、流式对话、工具轨迹与确认状态管理
│   │       │   ├── useMemory.ts        # MEMORY.md 与 Skills 列表读写状态
│   │       │   └── useAvatar.ts        # 大白三款头像切换状态
│   │       ├── components/
│   │       │   ├── Chat/               # ChatPanel、MessageItem、Composer、ConfirmCard、AgentTrace、MarkdownRenderer
│   │       │   ├── Sidebar/            # SessionSidebar（会话列表与新建/切换/删除）
│   │       │   ├── TopBar/             # TopBar（状态指示、头像切换与视图切换）
│   │       │   ├── Knowledge/          # KnowledgeView、MemoryDrawer（记忆与技能管理）
│   │       │   ├── Glass/              # GlassPrimitives 基础容器原语
│   │       │   └── icons/              # Icons.tsx 图标集
│   │       └── styles/
│   │           ├── tokens.css          # 设计变量令牌
│   │           └── global.css          # 全局基础样式
│   └── mobile/                   # 移动端预留目录（TypeScript · V1+ 接入 Expo / React Native）
│       └── README.md             # 占位与接入说明
├── data/                         # 运行期本地数据（与源码完全分离）
│   ├── MEMORY.md                 # 全局长期记忆（Markdown）
│   ├── skills/                   # 渐进式披露技能目录（*/SKILL.md）
│   │   └── daily-brief/SKILL.md  # 示例技能
│   ├── sessions/                 # 对话历史（<sessionId>.jsonl，不提交到 Git）
│   └── traces/                   # 轻量链路追踪日志（<YYYY-MM-DD>.jsonl，不提交到 Git）
├── docs/
│   ├── SPEC.md                   # 本文档（项目规范）
│   └── architecture.html         # 可交互全栈架构图（浏览器离线打开）
├── .env.example                  # 环境变量模板
├── .gitignore
└── README.md
```

---

## 3. 依赖方向与模块边界

### 3.1 后端单向依赖规则
```text
index.ts
  └── server/  ──▶  agent/  ──▶  llm/
        │             ├──▶  tools/
        │             ├──▶  memory/
        └──▶ store/ ◀─┘
        └──▶ memory/
        └──▶ tools/confirm.ts

所有域目录均可只读引用 config/ 与 types/；禁止出现反向或循环依赖。
```

### 3.2 前后端隔离红线
- `frontend/web/`（以及未来 `frontend/mobile/`）**只能**通过 HTTP REST 与 SSE 调用 `backend/src/server/`。
- 密钥（`LLM_API_KEY`）仅驻留于本地 `.env` 与后端进程内存，绝不透传给前端响应或日志。
- `data/sessions/*.jsonl`、`data/traces/*.jsonl` 与 `.env` 必须由 `.gitignore` 忽略，禁止误提交到远程仓库。

---

## 4. 接口与 SSE 事件协议

后端监听 `127.0.0.1`，端口默认为 `8787`，可通过 `PORT` 覆盖。Vite 代理 `/api` 和 `/health`。浏览器来源限本机 HTTP 开发端口 5173 和后端端口。

### 4.1 REST 端点
| 方法与路径 | 用途 | 请求体 / 响应 |
| --- | --- | --- |
| `GET /health` | 健康检查 | `{ ok: true, model: string, modelConfigured: boolean, workspaceDir: string }` |
| `GET /api/sessions` | 获取会话列表（按更新时间倒序） | `{ sessions: SessionSummary[] }` |
| `POST /api/sessions` | 新建会话 | `{ title?: string }` → `{ session: SessionSummary }` |
| `GET /api/sessions/:id` | 读取指定会话完整消息历史 | `{ session: SessionSummary, messages: ChatMessage[] }` |
| `DELETE /api/sessions/:id` | 删除指定会话的 `.jsonl` 文件 | `{ ok: true }` |
| `POST /api/chat` | 发起一轮对话并返回 **SSE 流** | `{ sessionId: string, message: string }` → `text/event-stream` |
| `POST /api/confirm` | 响应挂起中的工具确认请求 | `{ id: string, approved: boolean }` → `{ ok: true }` |
| `GET /api/memory` | 读取 `data/MEMORY.md` 原文与技能简介列表 | `{ content: string, skills: SkillSummary[] }` |
| `PUT /api/memory` | 覆盖保存 `data/MEMORY.md` | `{ content: string }` → `{ ok: true }` |

请求体使用 JSON，最大 1 MiB。创建会话成功返回 201，标题最多 200 个字符，省略时默认为「新对话」。首次对话完成后，默认标题从第一条用户消息提取。

无效参数返回 400，来源受限返回 403，会话或确认 ID 不存在或失效返回 404。同一会话生成期间再次生成或删除返回 409。开始流式输出前，客户端用 HTTP 状态和响应文本判断错误。流开始后用 `error` 事件报告失败，包含未配置密钥的情况。只有成功完成的轮次才会追加到会话 JSONL。中止对话不会撤销已执行的工具。

### 4.2 单通道 SSE 事件格式（`POST /api/chat`）
每条 SSE 帧采用标准 `event: <type>\ndata: <json>\n\n`：

| `event` | `data` 字段 | 说明 |
| --- | --- | --- |
| `delta` | `{ text: string }` | LLM 流式输出的文本增量片段 |
| `tool_start` | `{ callId: string, tool: string, args: Record<string, unknown> }` | 模型发起工具调用 |
| `confirm_request` | `{ id: string, callId: string, tool: string, args: Record<string, unknown>, timeoutMs: number }` | 危险工具挂起，等待前端提交 `/api/confirm` |
| `tool_result` | `{ callId: string, tool: string, ok: boolean, output: string }` | 工具执行结果或用户拒绝提示 |
| `done` | `{ sessionId: string, steps: number, traceId: string }` | 本轮推理完成且消息已追加写入 `.jsonl` |
| `error` | `{ message: string, traceId?: string }` | 本轮异常中止信息 |

---

## 5. 核心执行循环（`backend/src/agent/loop.ts`）

单轮对话采用清晰直线循环，设硬上限 `MAX_STEPS = 12` 防止死循环：

1. **加载上下文**：调用 `store/jsonl.ts` 载入会话历史，调用 `memory/loader.ts` 读取 `MEMORY.md` 与全部 `SKILL.md` 一句话简介，由 `agent/prompt.ts` 拼出 System Prompt。
2. **流式推理**：调用 `llm/client.ts` 请求 OpenAI 兼容 Chat Completions 接口，将文本增量实时通过 `delta` 事件推给前端，并聚合本轮的 `tool_calls`。
3. **无工具调用 → 收尾**：将本轮新增消息（用户提问、助手回复及中间工具消息）追加写入 `data/sessions/<id>.jsonl`，发送 `done` 事件结束。
4. **有工具调用 → 分流执行**：
   - 发送 `tool_start`；
   - 若工具属于 `confirm` 档，调用 `tools/confirm.ts` 注册 `Map<id, resolve>`、发送 `confirm_request` 并 `await` 决策（默认 `60s` 超时自动拒绝）；
   - 执行工具并将结果经 `tool_result` 推给前端，同时追加 `role: "tool"` 消息进入下一轮循环。

---

## 6. 工具原语与安全护栏（`backend/src/tools/`）

| 工具名 | 权限档位 | 参数 | 安全边界 |
| --- | --- | --- | --- |
| `read_file` | `auto` | `{ path: string }` | 允许读取 `WORKSPACE_DIR`、`data/MEMORY.md` 与 `data/skills/` 下文件；严格校验 `path.resolve` 禁止 `..` 越界 |
| `web_fetch` | `auto` | `{ url: string }` | 仅访问公网 HTTP(S)，不跟随重定向，10 秒超时 |
| `write_file` | `confirm` | `{ path: string, content: string }` | 仅允许写入 `WORKSPACE_DIR` 或 `data/MEMORY.md`，禁止路径穿越；写入前触发人工确认 |
| `run_bash` | `confirm` | `{ command: string, cwd?: string }` | 启动目录限于工作区，每条命令须确认，15 秒超时。命令以本机用户权限执行，无操作系统沙箱 |

文件、网页和命令的输出正文各限 16 KiB。每个确认 ID 仅能使用一次，超时或断连即失效。模型请求单次超时为 120 秒。

---

## 7. 持久化与技能规范（`data/`）

### 7.1 会话存储（`data/sessions/<id>.jsonl`）
- 每个会话对应一个独立的 `.jsonl` 文件，按行追加合法 JSON 对象：
  - 首行或元信息包含会话标题、创建时间；
  - 后续每行存储一条 `ChatMessage`（`id`、`role`、`content`、`toolCalls?`、`toolCallId?`、`name?`、`createdAt`）。
- 仅使用安全 ID 字符集（`^[a-zA-Z0-9_-]+$`），防止路径注入。

### 7.2 渐进式技能（`data/skills/<skill-name>/SKILL.md`）
每个技能目录包含一个 `SKILL.md`，顶部使用 YAML Frontmatter 声明名称与一句话描述：
```markdown
---
name: daily-brief
description: 根据工作区与记忆整理今日待办与简报
---
# 详细执行步骤...
```
`memory/loader.ts` 仅提取 `name`、`description` 和文件路径注入 System Prompt；模型判断需要该技能时，再自行调 `read_file` 加载全文。

### 7.3 对话追踪

按 UTC 日期向 `data/traces/YYYY-MM-DD.jsonl` 追加 `turn_start`、`llm_step`、`tool_call` 和 `turn_end` 事件。用 `traceId` 关联单轮的模型调用、工具参数、返回摘要及耗时。达到步数上限时记录 `max_steps` 并通过 SSE 发送 `error`。追踪写入失败不会中止对话。

---

## 8. 环境变量（`.env`）

见根目录 `.env.example`：
- `PORT`：后端监听端口（默认 `8787`）
- `LLM_API_KEY`：OpenAI 兼容接口密钥
- `LLM_BASE_URL`：接口基址（默认 `https://api.openai.com/v1`）
- `LLM_MODEL`：模型名称（默认 `gpt-4o-mini`）
- `WORKSPACE_DIR`：允许助手读写与执行命令的工作区根目录（留空使用项目根目录，相对路径按项目根目录解析）
- `CONFIRM_TIMEOUT_MS`：危险工具确认超时时间（默认 `60000` 毫秒）

---

## 9. 演进路线（平滑无重构）

| 阶段 | 新增内容 | 落点位置 | 对 V0 的影响 |
| --- | --- | --- | --- |
| **V1 · 双端与通道** | 移动端 App（RN / Expo + TS）、微信 / Telegram Bot、轻量 Cron 定时任务 | `frontend/mobile/`、`backend/src/channels/`、`backend/src/scheduler/` | 复用 `agent/loop.ts` 与既有 HTTP/SSE 接口；按需再抽 `frontend/shared/` |
| **V2 · 生态与隔离** | MCP 外部工具接入（浏览器/GitHub/Obsidian）、Docker 沙箱替代本机 `run_bash`、可选 SQLite 存储 | `backend/src/tools/mcp.ts`、`backend/src/tools/sandbox.ts`、`backend/src/store/sqlite.ts` | 仅在目标域目录内增量扩展或切换实现，主循环与前端零改动 |
