# Dabai Personal Agent (V0)

使用 TypeScript、Express 和 React 构建的本机个人 AI 助理。会话和长期记忆保存在本地文件中。

- 架构规范：[docs/SPEC.md](./docs/SPEC.md)
- 交互式架构图：[docs/architecture.html](./docs/architecture.html)（直接用浏览器打开）

## 目录总览

- `backend/`：独立后端服务（Node.js 22+ · Express · TypeScript，按 `config / server / agent / llm / tools / memory / store / types` 分域建目录）
- `frontend/web/`：Web 单页聊天端（Vite + React + TypeScript，含 3 张大白头像素材）
- `frontend/mobile/`：移动端预留目录（TypeScript，V1+ 接入）
- `data/`：本地运行期数据（`MEMORY.md`、`skills/*/SKILL.md`、`sessions/*.jsonl`、`traces/*.jsonl`）
- `docs/`：项目规范 `SPEC.md` 与离线架构图 `architecture.html`

## 快速启动

使用 Node.js 22 或以上版本。从包含 `backend/` 的目录启动后端。

```bash
cd backend
npm ci
npm run dev
```

另开一个终端，在同一个项目根目录下启动前端。

```bash
cd frontend/web
npm ci
npm run dev
```

打开 [工作台](http://localhost:5173)。开发服务器会把 `/api` 和 `/health` 转发到本机的 8787 端口。

- **无需密钥**即可新建、切换、删除会话，读写长期记忆并查看技能简介。手动保存会覆盖 `data/MEMORY.md`，空字符串会清空记忆。
- **使用 AI 对话**时，在后端项目根目录（与 `.env.example` 同级）创建 `.env`，已有文件请直接编辑。按模板设置 `LLM_API_KEY`、`LLM_BASE_URL` 和 `LLM_MODEL`，重启后端。模型服务需支持 OpenAI 兼容的 Chat Completions 流式响应和工具调用。基址应包含服务要求的版本路径，客户端自行追加 `/chat/completions`。
- [健康检查](http://localhost:8787/health) 的 `modelConfigured` 仅表示已设置非空密钥。缺少密钥时，聊天会返回 SSE `error` 事件，历史记录保持原样。

## 数据和工具

服务仅监听本机，面向单用户。发送对话时，模型提供方会收到本轮提问、会话历史、长期记忆、技能简介及本轮工具返回的内容。不要在记忆里保存密钥。请给 `WORKSPACE_DIR` 指定适合模型读取的工作目录，默认使用当前项目根目录。

模型可自动读取工作区文件和访问公网网页。写文件、执行 Bash 前需要逐次确认，超时或断连会取消待确认请求。**获准执行的 Bash 命令拥有当前系统用户的权限**，工作目录只指定起始位置，V0 没有系统沙箱。停止对话不会撤销已经执行的操作。

每轮对话有一个 `traceId`。追踪记录写入 `data/traces/YYYY-MM-DD.jsonl`，包含提问、回复摘要、工具参数、输出片段和耗时。日志按天单独保存，删除会话不会删除这些日志。

## 验证

在 `backend/` 内执行 `npm run typecheck`、`npm test` 和 `npm run build`。测试使用临时数据目录和本地模拟模型，不需要真实密钥。构建后可用 `npm start` 启动编译版。
