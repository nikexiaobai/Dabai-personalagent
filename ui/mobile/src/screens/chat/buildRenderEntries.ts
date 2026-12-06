import type { Message } from '@dabai/shared';
import type { ActivityStep } from '../../components/ToolActivityGroup';

/** 把消息列表折叠为「消息 + 工具活动组」渲染条目 */
export type RenderEntry =
  | { kind: 'message'; key: string; message: Message; groupedSteps?: ActivityStep[]; groupRunning?: boolean; streaming?: boolean }
  | { kind: 'activity_only'; key: string; steps: ActivityStep[]; isRunning: boolean; incompleteNotice?: boolean };

export function buildRenderEntries(messages: Message[], isRunning: boolean, isAwaitingApproval: boolean): RenderEntry[] {
  const entries: RenderEntry[] = [];
  let pendingSteps: ActivityStep[] = [];
  let pendingKey = '';

  const flushStepsOnly = (incompleteNotice = false) => {
    if (!pendingSteps.length) return;
    entries.push({
      kind: 'activity_only',
      key: `act-${pendingKey}`,
      steps: pendingSteps,
      isRunning: isRunning && pendingSteps.some((s) => s.tool.status === 'running'),
      incompleteNotice,
    });
    pendingSteps = [];
    pendingKey = '';
  };

  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === 'user') {
      flushStepsOnly(false);
      entries.push({ kind: 'message', key: m.id, message: m });
      continue;
    }

    const hasTools = Boolean(m.toolCalls?.length);
    const hasContent = Boolean(m.content.trim());
    const isLast = i === messages.length - 1;

    if (hasTools) {
      if (!pendingKey) pendingKey = m.id;
      m.toolCalls!.forEach((tc, idx) => {
        pendingSteps.push({
          tool: tc,
          thought: idx === 0 && hasContent ? m.content.trim() : undefined,
        });
      });

      // If this tool message is the final message in the list, decide whether it's still running or stopped silently
      if (isLast) {
        const silentStop = !isRunning && !isAwaitingApproval;
        flushStepsOnly(silentStop);
      }
      continue;
    }

    if (hasContent) {
      const stepsForMsg = pendingSteps.length ? pendingSteps : undefined;
      const groupRun = Boolean(stepsForMsg && isRunning && stepsForMsg.some((s) => s.tool.status === 'running'));
      pendingSteps = [];
      pendingKey = '';
      entries.push({
        kind: 'message',
        key: m.id,
        message: m,
        groupedSteps: stepsForMsg,
        groupRunning: groupRun,
        streaming: isRunning && isLast && m.content.length > 0,
      });
    } else if (isLast && pendingSteps.length > 0) {
      flushStepsOnly(!isRunning && !isAwaitingApproval);
    }
  }

  return entries;
}
