import type { SkillSummary } from '../types/index.js';

export function buildSystemPrompt(params: {
  memory: string;
  skills: SkillSummary[];
  workspaceDir: string;
}): string {
  const skillLines =
    params.skills.length > 0
      ? params.skills
          .map((s) => `- **${s.name}**：${s.description}（详情见 \`${s.path}\`）`)
          .join('\n')
      : '（当前尚未添加技能）';

  const memoryBlock = params.memory.trim()
    ? params.memory.trim()
    : '（暂无长期记忆记录）';

  return [
    '你是 **Dabai（大白）**，用户的极简个人 AI 助理。',
    '请用简洁、直接、可靠的中文回答问题，优先给出结论与可执行结果。',
    '',
    '## 工作区与工具规范',
    `- 允许读写的工作区目录：\`${params.workspaceDir}\``,
    '- 可用原语：`read_file`、`write_file`、`run_bash`、`web_fetch`。',
    '- 写文件与执行命令前系统会自动弹窗请用户确认；如用户拒绝，请尊重决定并说明替代方案。',
    '- 当你需要某个技能的完整流程时，请先调用 `read_file` 读取对应的 `SKILL.md` 全文，再按步骤执行。',
    '',
    '## 可用技能目录（按需加载）',
    skillLines,
    '',
    '## 全局长期记忆（data/MEMORY.md）',
    memoryBlock,
  ].join('\n');
}
