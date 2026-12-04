import type { Message, ToolCallRecord } from '@dabai/shared';
import { sessionStore } from '../storage/sessionStore.ts';
import { callToolModel, type WireMessage } from './llm.ts';

export const DEFAULT_MAX_HISTORY_CHARS = 20_000;
export const DEFAULT_MIN_RECENT_MESSAGES = 6;
export const DEFAULT_MAX_SINGLE_MESSAGE_CHARS = 6_000;
export const DEFAULT_COMPACT_TRIGGER_MESSAGES = 24;
export const DEFAULT_COMPACT_TRIGGER_CHARS = 22_000;
export const DEFAULT_COMPACT_KEEP_RECENT = 8;

const COMPACT_SYSTEM_PROMPT = `你是 Dabai 的会话上下文压缩器。
请把「已有历史摘要（如有）」与「待折叠的较早对话」合并提炼为一份紧凑、准确、可直接用于续聊的中文摘要（控制在 600 字以内）。
必须保留：
1. 用户的核心目标、明确约束与偏好变化
2. 已得出的关键结论、重要数值、文件路径、工具/沙箱关键结果
3. 尚未完成的待办或后续约定
严禁编造未出现的信息，去掉寒暄和重复措辞，直接输出分点摘要正文。`;

function clipText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…（已截断，原长 ${clean.length} 字）`;
}

export function formatToolDigest(toolCalls: ToolCallRecord[], maxResultChars = 320): string {
  return toolCalls
    .map((tc) => {
      const argStr =
        tc.args && Object.keys(tc.args).length > 0 ? clipText(JSON.stringify(tc.args), 120) : '';
      const resStr = tc.result ? clipText(tc.result.replace(/\s+/g, ' '), maxResultChars) : '';
      const head = `[工具 ${tc.name}${argStr ? `(${argStr})` : ''} · ${tc.status}]`;
      return resStr ? `${head} ${resStr}` : head;
    })
    .join('\n');
}

/**
 * 将历史消息转为发给模型的文本，保留历史工具调用关键摘要防止跨轮失忆
 */
export function formatMessageForWire(msg: Message, maxToolResultChars = 320): string {
  const body = msg.content?.trim() ?? '';
  if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
    const digest = formatToolDigest(msg.toolCalls, maxToolResultChars);
    return body ? `${digest}\n\n${body}` : digest;
  }
  return body;
}

function sliceAfterCompacted(messages: Message[], compactedUntilMsgId?: string | null): Message[] {
  if (!compactedUntilMsgId) return messages;
  const idx = messages.findIndex((m) => m.id === compactedUntilMsgId);
  return idx >= 0 ? messages.slice(idx + 1) : messages;
}

export interface AssembleContextParams {
  rolePrompt: string;
  memoryPrompt: string;
  messages: Message[];
  compactionSummary?: string | null;
  compactedUntilMsgId?: string | null;
  maxHistoryChars?: number;
  minRecentMessages?: number;
  maxSingleMessageChars?: number;
}

export interface AssembledContext {
  wire: WireMessage[];
  activeMessageCount: number;
  activeChars: number;
  droppedCount: number;
}

/**
 * 上下文预算装配器：
 * System（角色指令 + L0/L1 记忆 + 历史压缩摘要）+ 最近预算内对话（含精简工具摘要）
 */
export function assembleContextMessages(params: AssembleContextParams): AssembledContext {
  const maxHistoryChars = params.maxHistoryChars ?? DEFAULT_MAX_HISTORY_CHARS;
  const minRecentMessages = params.minRecentMessages ?? DEFAULT_MIN_RECENT_MESSAGES;
  const maxSingleChars = params.maxSingleMessageChars ?? DEFAULT_MAX_SINGLE_MESSAGE_CHARS;

  const activeSource = sliceAfterCompacted(params.messages, params.compactedUntilMsgId);
  const formatted: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (let i = 0; i < activeSource.length; i += 1) {
    const msg = activeSource[i];
    const raw = formatMessageForWire(msg);
    if (!raw) continue;
    const isLatest = i === activeSource.length - 1;
    const cap = isLatest ? maxHistoryChars : maxSingleChars;
    formatted.push({ role: msg.role, content: clipText(raw, cap) });
  }

  const keptReversed: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let activeChars = 0;
  const hardCeiling = Math.floor(maxHistoryChars * 1.25);

  for (let i = formatted.length - 1; i >= 0; i -= 1) {
    const item = formatted[i];
    const len = item.content.length;
    const withinBudget = activeChars + len <= maxHistoryChars;
    const needMinRecent = keptReversed.length < minRecentMessages && activeChars + len <= hardCeiling;
    if (keptReversed.length === 0 || withinBudget || needMinRecent) {
      keptReversed.push(item);
      activeChars += len;
    } else {
      break;
    }
  }

  const kept = keptReversed.reverse();
  const droppedCount = formatted.length - kept.length;

  const systemSections = [params.rolePrompt.trim(), params.memoryPrompt.trim()].filter(Boolean);
  if (params.compactionSummary?.trim()) {
    systemSections.push(`## 历史对话压缩摘要（更早轮次已折叠）\n${params.compactionSummary.trim()}`);
  }
  if (droppedCount > 0) {
    systemSections.push(
      `注：为控制上下文预算，已略过摘要之后较早的 ${droppedCount} 条消息，以下展示最近的 ${kept.length} 条对话。`,
    );
  }

  const wire: WireMessage[] = [
    { role: 'system', content: systemSections.join('\n\n') },
    ...kept.map((m) => ({ role: m.role, content: m.content })),
  ];

  return {
    wire,
    activeMessageCount: kept.length,
    activeChars,
    droppedCount,
  };
}

export interface CompactionSliceOptions {
  triggerMessageCount?: number;
  triggerChars?: number;
  keepRecentCount?: number;
  minCompactBatch?: number;
}

/**
 * 判断会话是否达到滚动压缩阈值；达到时返回待折叠的旧消息切片（不触碰流式消息与最近 N 条）
 */
export function selectCompactionSlice(
  messages: Message[],
  compactedUntilMsgId?: string | null,
  options?: CompactionSliceOptions,
): { toCompact: Message[]; untilMsgId: string } | null {
  const triggerMessages = options?.triggerMessageCount ?? DEFAULT_COMPACT_TRIGGER_MESSAGES;
  const triggerChars = options?.triggerChars ?? DEFAULT_COMPACT_TRIGGER_CHARS;
  const keepRecent = options?.keepRecentCount ?? DEFAULT_COMPACT_KEEP_RECENT;
  const minBatch = options?.minCompactBatch ?? 4;

  const candidates = sliceAfterCompacted(messages, compactedUntilMsgId).filter((m) => m.status !== 'streaming');
  const foldableCount = candidates.length - keepRecent;
  if (foldableCount < minBatch) return null;

  let totalChars = 0;
  for (const m of candidates) totalChars += formatMessageForWire(m).length;

  if (candidates.length < triggerMessages && totalChars < triggerChars) {
    return null;
  }

  const toCompact = candidates.slice(0, foldableCount);
  return {
    toCompact,
    untilMsgId: toCompact[toCompact.length - 1].id,
  };
}

export type CompactionSummarizer = (systemPrompt: string, userPrompt: string) => Promise<string | null>;

export interface CompactionResult {
  compacted: boolean;
  compactedCount?: number;
  untilMsgId?: string;
  summary?: string;
}

/**
 * 后台滚动压缩：将超过阈值的较早消息折叠写入 sessions.compaction_summary（原始消息仍在 SQLite 完整保留）
 */
export async function compactSessionIfNeeded(
  sessionId: string,
  options?: CompactionSliceOptions & { summarizer?: CompactionSummarizer },
): Promise<CompactionResult> {
  const detail = sessionStore.getDetail(sessionId);
  if (!detail) return { compacted: false };

  const state = sessionStore.getCompactionState(sessionId);
  const slice = selectCompactionSlice(detail.messages, state.untilMsgId, options);
  if (!slice) return { compacted: false };

  const transcriptLines = slice.toCompact
    .map((m) => {
      const roleLabel = m.role === 'user' ? '用户' : '助手';
      const content = formatMessageForWire(m, 220);
      return content ? `${roleLabel}：${clipText(content, 800)}` : '';
    })
    .filter(Boolean);

  if (transcriptLines.length === 0) return { compacted: false };

  const inputParts: string[] = [];
  if (state.summary?.trim()) {
    inputParts.push(`【已有历史摘要】\n${state.summary.trim()}`);
  }
  inputParts.push(`【待折叠对话（共 ${slice.toCompact.length} 条）】\n${clipText(transcriptLines.join('\n'), 10_000)}`);

  const summarizer = options?.summarizer ?? callToolModel;
  const rawSummary = await summarizer(COMPACT_SYSTEM_PROMPT, inputParts.join('\n\n'));
  const summary = rawSummary?.trim();
  if (!summary) return { compacted: false };

  const finalSummary = clipText(summary, 1_400);
  sessionStore.saveCompactionState(sessionId, finalSummary, slice.untilMsgId);
  sessionStore.checkpoint(
    sessionId,
    `compact-${Date.now()}`,
    detail.status,
    detail.fencingToken,
    `上下文滚动压缩（折叠 ${slice.toCompact.length} 条历史消息）`,
    { kind: 'compaction', compactedCount: slice.toCompact.length, untilMsgId: slice.untilMsgId },
  );

  return {
    compacted: true,
    compactedCount: slice.toCompact.length,
    untilMsgId: slice.untilMsgId,
    summary: finalSummary,
  };
}
