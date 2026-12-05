import type { AgentProfile } from '@dabai/shared';
import { tools } from '../skills/registry.ts';
import type { AgentTool } from '../skills/types.ts';

function buildLocalControlGuidance(roleTools: AgentTool[]): string {
  const hasMacDesktop = roleTools.some((t) => t.name.startsWith('mcp__mac_desktop__'));
  const hasLocalBrowser = roleTools.some((t) => t.name.startsWith('mcp__local_browser__'));
  if (!hasMacDesktop && !hasLocalBrowser) return '';

  const lines = ['## 本机电脑与浏览器操控守则'];
  if (hasLocalBrowser) {
    lines.push(
      '- 网页类任务优先使用 `mcp__local_browser__*` 工具：先通过 `browser_snapshot` 读取页面无障碍树与元素引用再交互，必要时配合 `browser_take_screenshot` 核对画面。',
    );
  }
  if (hasMacDesktop) {
    lines.push(
      '- 桌面软件操控使用 `mcp__mac_desktop__*` 工具：先通过 `app` / `window` / `see` / `inspect_ui` 了解当前窗口与元素；调用 `app`（launch/open/switch/focus）、`click`、`type`、`press` 执行前台操作时请显式传 `foreground: true`（避免后台投递报 unconfirmed）；需要直接看屏幕画面时调用 `image` 并设置 `format: "data"`（建议 `max_dimension: 1280`）。',
      '- 连续点击或输入多个已知元素时可高效连贯执行，不必每点一下就重新 `inspect_ui`，在关键节点或操作完成后再检查界面确认最终结果。',
      '- 若工具提示缺少 macOS「辅助功能（Accessibility）」或「屏幕录制（Screen Recording）」权限，立即明确告知用户在「系统设置 → 隐私与安全性」勾选授权，不要盲目重试。',
    );
  }
  lines.push(
    '- 屏幕租约保护已开启：用户移动鼠标/敲击键盘或点击接管时，系统会立即原子暂停操控并焚毁本轮临时截图；收到系统提示「用户已归还屏幕控制权」后再从断点继续。',
    '- 严禁未经用户明确要求就执行删除重要文件、发送对外消息/邮件、支付转账或修改系统敏感设置等不可逆高风险动作。',
  );
  return lines.join('\n');
}

function buildSuperAgentRouterGuidance(roleTools: AgentTool[], isWorkerSession: boolean): string {
  if (isWorkerSession) {
    return [
      '## Super-Agent 后台 Worker 执行守则',
      '- 你当前运行在独立后台 Worker 会话中，专注按工单 Mandate 独立完成任务并给出清晰、结构化的交付总结。',
      '- 如遇到高危审批、缺少关键决策或无法继续的阻塞，请直接说明卡点与建议选项，系统会自动把该任务置顶提醒用户拍板。',
    ].join('\n');
  }
  if (!roleTools.some((t) => t.name === 'dispatch_task')) return '';
  return [
    '## Super-Agent 任务派发与待办守则（Router / Worker）',
    '- 当用户说“记个待办/提醒我以后做某事”时，调用 `create_task` 写入侧边栏与任务列表。',
    '- 当用户明确要求“后台去做/异步跑/并行处理多个调研或重任务/建个任务你去跑完告诉我”时，调用 `dispatch_task` 创建工单并立即拉起独立后台 Worker 并发执行（可在一轮内并发派发多个任务），主对话简洁确认已派单即可，无需卡住当前聊天。',
    '- 用户询问待办进度或后台任务成果时，调用 `list_tasks` 查看最新状态与交付摘要。',
  ].join('\n');
}

/**
 * 按角色工具白名单（L4 Manifest 隔离）与会话类型拼装可用工具与系统指令
 */
export function resolveRoleToolsAndPrompt(agent: AgentProfile | null, isWorkerSession: boolean): {
  allowedSet: Set<string> | null;
  roleTools: AgentTool[];
  rolePrompt: string;
} {
  const baseRolePrompt = agent?.systemPrompt || '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。';
  const allowedSet = agent?.allowedTools?.length ? new Set(agent.allowedTools) : null;
  // Worker 禁止递归再派发子 Worker
  const roleTools = (allowedSet ? tools.filter((t) => allowedSet.has(t.name)) : tools).filter(
    (t) => !(isWorkerSession && t.name === 'dispatch_task'),
  );
  const extraGuidance = [
    buildLocalControlGuidance(roleTools),
    buildSuperAgentRouterGuidance(roleTools, isWorkerSession),
  ].filter(Boolean);
  const rolePrompt = extraGuidance.length > 0 ? `${baseRolePrompt}\n\n${extraGuidance.join('\n\n')}` : baseRolePrompt;
  return { allowedSet, roleTools, rolePrompt };
}
