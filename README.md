# Dabai Personal Agent (V0)

全栈 TypeScript、目录规整、逻辑极简的个人 AI 助理骨架。

- 架构规范：[docs/SPEC.md](./docs/SPEC.md)
- 交互式架构图：[docs/architecture.html](./docs/architecture.html)（直接用浏览器打开）

## 目录总览

- `backend/`：独立后端服务（Node.js 22+ · Hono · TypeScript，按 `config / server / agent / llm / tools / memory / store / types` 分域建目录）
- `frontend/web/`：Web 单页聊天端（Vite + React + TypeScript，含 3 张大白头像素材）
- `frontend/mobile/`：移动端预留目录（TypeScript，V1+ 接入）
- `data/`：本地运行期数据（`MEMORY.md`、`skills/*/SKILL.md`、`sessions/*.jsonl`）
- `docs/`：项目规范 `SPEC.md` 与离线架构图 `architecture.html`

## 快速启动

1. 复制环境变量模板并填写模型配置：
   ```bash
   cp .env.example .env
   ```
2. 启动后端（默认 `:8787`）：
   ```bash
   cd backend
   npm install
   npm run dev
   ```
3. 启动 Web 前端（默认 `:5173`，已配置 `/api` 代理到 `:8787`）：
   ```bash
   cd frontend/web
   npm install
   npm run dev
   ```
