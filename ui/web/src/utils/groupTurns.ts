import type { Message } from '@dabai/shared';
import type { ActivityStep } from '../components/ToolActivityGroup';

export type RenderItem =
  | { kind: 'user'; message: Message }
  | {
      kind: 'assistant_turn';
      id: string;
      steps: ActivityStep[];
      finalMessage: Message | null;
      isLatest: boolean;
    };

/**
 * 将连续的工具调用步骤与紧随其后的最终回复聚合为单个助手回合，
 * 避免每调用一次工具就重复渲染一个头像与一整条工具框。
 */
export function groupMessagesIntoTurns(messages: Message[]): RenderItem[] {
  const items: RenderItem[] = [];
  let currentTurn: { id: string; steps: ActivityStep[]; finalMessage: Message | null } | null = null;

  const flushTurn = () => {
    if (!currentTurn) return;
    if (currentTurn.steps.length > 0 || currentTurn.finalMessage?.content) {
      items.push({
        kind: 'assistant_turn',
        id: currentTurn.id,
        steps: currentTurn.steps,
        finalMessage: currentTurn.finalMessage,
        isLatest: false,
      });
    }
    currentTurn = null;
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      flushTurn();
      items.push({ kind: 'user', message: msg });
      continue;
    }

    const hasTools = Boolean(msg.toolCalls && msg.toolCalls.length > 0);
    const hasText = Boolean(msg.content && msg.content.trim());
    if (!hasTools && !hasText) continue;

    // 若上一个回合已经有独立的最终文本回复（例如定时助手连发多条独立消息），则新起一个回合
    if (currentTurn && currentTurn.finalMessage) {
      flushTurn();
    }

    if (!currentTurn) {
      currentTurn = { id: msg.id, steps: [], finalMessage: null };
    }

    if (hasTools && msg.toolCalls) {
      const thought = msg.content.trim() || undefined;
      msg.toolCalls.forEach((tool, idx) => {
        currentTurn!.steps.push({ tool, thought: idx === 0 ? thought : undefined });
      });
    } else if (hasText) {
      currentTurn.finalMessage = msg;
    }
  }

  flushTurn();

  const last = items[items.length - 1];
  if (last && last.kind === 'assistant_turn') {
    last.isLatest = true;
  }
  return items;
}
