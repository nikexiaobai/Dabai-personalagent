---
name: auto-commit
description: >-
  Dabai Personal Agent 项目级自动 Git 提交规范。每当 Agent 在本仓库完成任意代码、样式、配置或文档修改并通过构建/类型检查后，必须自动激活并执行本 Skill，将本次变更总结为符合 Conventional Commits 规范的中文提交信息并完成本地 git add 与 git commit（无需等待用户额外提醒）。
---

# Dabai 项目级自动 Git 提交 Skill

凡是在本仓库内产生文件改动并完成验证后，在回复用户之前**自动执行**以下流程：

## 1. 变更与安全预检
先检查工作区变更状态与差异：
```bash
git status --short
git diff --stat
```
- 如果工作区完全干净（无任何文件改动），直接跳过提交，无需报错。
- **安全红线检查**：确认暂存范围内不包含 `.env`（允许 `.env.example`）、明文 API Key、`node_modules/`、`dist/` 或本地 `.db`/`.sqlite` 文件。如误出现，先补齐 `.gitignore` 再继续。
- **构建检查**：确认涉及改动的模块已通过验证（`brain` 跑 `tsc --noEmit`，`ui/web` 跑 `tsc -b && vite build`）；若当前代码存在编译错误，**先修复再提交**，禁止把报错代码提交进历史。

## 2. 生成规范化提交信息（Conventional Commits）
- **Type**：`feat`（新功能）、`fix`（修复）、`refactor`（重构）、`style`（纯样式/视觉调整）、`docs`（文档/规范）、`chore`（工程配置/Skill/依赖）
- **Scope**：优先使用本项目目录域，如 `ui/web`、`brain`、`runner`、`shared`、`docs`、`repo`
- **格式**（中文简明描述）：
```text
<type>(<scope>): <一句话说清改了什么>

- <改动要点 1>
- <改动要点 2>
```

## 3. 执行本地提交
```bash
git add -A
git commit -m "<标题>" -m "<要点详情>"
```
- 默认**只做本地 commit，不自动 `git push`**，除非用户明确要求推送远端。
- 严禁使用 `--no-verify` 或改写已有历史（`--amend` / `reset --hard` 需用户明确授权）。

## 4. 在最终回复中附带简短提交回执
在正常回复结尾用 1 行附上本次提交结果即可（保持简洁，不刷屏）：
> 已自动提交：`<short-hash>` `<commit title>`
