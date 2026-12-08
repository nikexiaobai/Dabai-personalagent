import { randomUUID } from 'node:crypto';
import type { AgentProfile, ToolCallRecord } from '@dabai/shared';
import { dispatchNotifications } from '../channels/dispatcher.ts';
import { toolMap } from '../tools/registry.ts';
import { normalizeToolOutput, type ToolImageAttachment } from '../tools/types.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { DEFAULT_APPROVAL_TTL_MS, formatApprovalSummary, hashToolArgs } from '../vault/approval.ts';
import { streamLLM, type ParsedToolCall, type WireMessage } from '../llm/client.ts';
import { isScreenControlTool, screenLease, ScreenLeasePreemptedError } from './screenLease.ts';
import { MAX_TURNS, type ActiveRun, type AgentLoopDeps } from './types.ts';

export function suspendForL3Approval(params: {
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  agent: AgentProfile | null;
  msgId: string;
  text: string;
  tc: ParsedToolCall;
  records: ToolCallRecord[];
  deps: AgentLoopDeps;
}): void {
  const { sessionId, runId, token, active, agent, msgId, text, tc, records, deps } = params;
  const argsHash = hashToolArgs(tc.name, tc.args);
  const summary = formatApprovalSummary(tc.name, tc.args);
  const rec: ToolCallRecord = {
    id: tc.id,
    name: tc.name,
    riskTier: 'L3',
    args: tc.args,
    status: 'awaiting_approval',
  };
  records.push(rec);
  active.liveText.delete(msgId);
  sessionStore.updateMessage(msgId, text, 'done', records);

  const approval = sessionStore.createApproval({
    sessionId,
    agentId: agent?.id ?? 'dabai',
    messageId: msgId,
    toolCallId: tc.id,
    toolName: tc.name,
    riskTier: 'L3',
    args: tc.args,
    argsHash,
    summary,
    expiresAt: new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS).toISOString(),
  });

  sessionStore.checkpoint(sessionId, runId, 'awaiting_approval', token, `挂起等待 L3 审批：${tc.name}`, {
    kind: 'approval_suspended',
    approvalId: approval.id,
    toolCallId: tc.id,
    toolName: tc.name,
    riskTier: 'L3',
    argsHash,
  });
  sessionStore.releaseLock(sessionId, token, 'awaiting_approval');
  deps.clearActiveRun(sessionId);
  deps.onWorkerLifecycle?.(sessionId, {
    state: 'needs_human',
    reason: `等待你审批高危操作（L3）：${summary}`,
  });
  deps.pushSession(sessionId);
  deps.emitGlobal({
    type: 'approval_requested',
    approvalId: approval.id,
    agentId: agent?.id ?? 'dabai',
    agentName: agent?.name ?? '大白',
    avatar: agent?.avatar ?? 'dabai',
    sessionId,
    toolName: tc.name,
    summary,
    createdAt: approval.createdAt,
  });

  if (agent?.notifyChannels?.length) {
    void dispatchNotifications(agent.notifyChannels, {
      title: `${agent.name} 等待你审批（L3）`,
      body: `${summary}\n请打开 Dabai 确认是否放行该操作。`,
      eventType: 'approval_requested',
      agentId: agent.id,
      agentName: agent.name,
      sessionId,
      createdAt: approval.createdAt,
    });
  }
  deps.emitGlobal({ type: 'agents_changed' });
}

export async function executeSingleToolCall(params: {
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  agent: AgentProfile | null;
  msgId: string;
  text: string;
  tc: ParsedToolCall;
  allowedSet: Set<string> | null;
  records: ToolCallRecord[];
  turnImages: ToolImageAttachment[];
  wire: WireMessage[];
  deps: AgentLoopDeps;
}): Promise<{ suspendedForL3: boolean }> {
  const { sessionId: id, runId, token, active, agent, msgId, text, tc, allowedSet, records, turnImages, wire, deps } =
    params;

  const def = toolMap.get(tc.name);
  const permitted = Boolean(def && (!allowedSet || allowedSet.has(tc.name)));
  const riskTier = def?.riskTier ?? 'L0';

  // 若模型生成的参数 JSON 被截断或格式异常，直接向模型返回语法错误，严禁以空对象 {} 误执行工具或弹出无效 L3 审批
  if (tc.parseError) {
    const rec: ToolCallRecord = {
      id: tc.id,
      name: tc.name,
      riskTier,
      args: tc.args,
      status: 'error',
      result: tc.parseError,
      durationMs: 0,
    };
    records.push(rec);
    sessionStore.updateMessage(msgId, text, 'streaming', records);
    wire.push({ role: 'tool', tool_call_id: tc.id, content: tc.parseError });
    deps.pushSession(id);
    return { suspendedForL3: false };
  }

  // L3 高危操作闸门：持久化参数摘要审批单并零内存挂起会话（释放锁，重启不丢失）
  if (def && permitted && riskTier === 'L3') {
    suspendForL3Approval({ sessionId: id, runId, token, active, agent, msgId, text, tc, records, deps });
    return { suspendedForL3: true };
  }

  const rec: ToolCallRecord = { id: tc.id, name: tc.name, riskTier, args: tc.args, status: 'running' };
  records.push(rec);
  sessionStore.updateMessage(msgId, text, 'streaming', records);

  sessionStore.checkpoint(id, runId, 'running', token, `准备执行 ${tc.name} [${riskTier}]`, {
    kind: 'tool_intent',
    toolCallId: tc.id,
    toolName: tc.name,
    riskTier,
    args: tc.args,
  });
  deps.pushSession(id);

  const t0 = Date.now();
  const usesScreen = Boolean(def && permitted && isScreenControlTool(tc.name));
  try {
    if (!def) {
      rec.result = `未知工具：${tc.name}`;
      rec.status = 'error';
    } else if (!permitted) {
      rec.result = `当前角色无权调用工具：${tc.name}`;
      rec.status = 'error';
    } else if (usesScreen) {
      screenLease.acquire(id, agent?.name ?? '大白', () => {
        active.abort.abort();
      });
      screenLease.beginAgentAction(id);
      try {
        const out = normalizeToolOutput(
          await def.execute(tc.args, { sessionId: id, agentId: agent?.id ?? 'dabai' }),
        );
        rec.result = out.text;
        if (out.images.length > 0) turnImages.push(...out.images);
        rec.status = 'success';
      } finally {
        screenLease.endAgentAction(id);
      }
    } else {
      const out = normalizeToolOutput(
        await def.execute(tc.args, { sessionId: id, agentId: agent?.id ?? 'dabai' }),
      );
      rec.result = out.text;
      if (out.images.length > 0) turnImages.push(...out.images);
      rec.status = 'success';
    }
  } catch (e) {
    if (e instanceof ScreenLeasePreemptedError) {
      rec.status = 'error';
      rec.result = e.message;
      rec.durationMs = Date.now() - t0;
      sessionStore.updateMessage(msgId, text, 'done', records);
      throw e;
    }
    rec.status = 'error';
    rec.result = e instanceof Error ? e.message : '工具执行失败';
  }
  rec.durationMs = Date.now() - t0;

  if (screenLease.isPreemptedFor(id)) {
    sessionStore.updateMessage(msgId, text, 'done', records);
    throw new ScreenLeasePreemptedError(screenLease.getState().pauseReason || undefined);
  }

  sessionStore.updateMessage(msgId, text, 'streaming', records);
  wire.push({ role: 'tool', tool_call_id: tc.id, content: rec.result });

  sessionStore.checkpoint(id, runId, 'running', token, `完成工具 ${tc.name} (${rec.status})`, {
    kind: 'tool_result',
    toolCallId: tc.id,
    toolName: tc.name,
    status: rec.status,
    durationMs: rec.durationMs,
  });
  deps.pushSession(id);
  return { suspendedForL3: false };
}

export async function runMaxTurnsWrapUp(params: {
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  wire: WireMessage[];
  reachedLimit?: boolean;
  burnTurnScreenshots: () => void;
  deps: AgentLoopDeps;
}): Promise<string> {
  const { sessionId: id, runId, token, active, wire, reachedLimit = true, burnTurnScreenshots, deps } = params;
  sessionStore.renewLock(id, deps.owner, token);
  wire.push({
    role: 'user',
    content: reachedLimit
      ? `[系统提示] 本轮已达到最大连续执行步数上限（${MAX_TURNS} 步）。请不再调用工具，直接用简洁中文向用户汇报目前已完成的进度和结果；如果任务尚未全部做完，说明还差哪一步，并提示用户回复「继续」即可接着执行。`
      : '[系统提示] 工具已执行完毕，请不再调用工具，直接基于上方工具返回结果用简洁中文回复用户。',
  });
  const wrapMsgId = `m-a-${randomUUID().slice(0, 8)}`;
  sessionStore.addMessage(id, { id: wrapMsgId, role: 'assistant', content: '', status: 'streaming' });
  active.liveText.set(wrapMsgId, '');
  deps.pushSession(id);

  let wrapText = '';
  try {
    await streamLLM({
      messages: wire,
      tools: [],
      sessionId: id,
      signal: active.abort.signal,
      onDelta: (chunk) => {
        wrapText += chunk;
        active.liveText.set(wrapMsgId, wrapText);
        deps.emit(id, { type: 'delta', sessionId: id, messageId: wrapMsgId, text: chunk });
      },
    });
  } finally {
    burnTurnScreenshots();
  }

  const finalText =
    wrapText.trim() ||
    (reachedLimit
      ? `本轮已执行满 ${MAX_TURNS} 步并暂停，回复「继续」我可以接着完成剩余操作。`
      : '已完成上述工具操作。');
  active.liveText.delete(wrapMsgId);
  sessionStore.updateMessage(wrapMsgId, finalText, 'done');
  sessionStore.checkpoint(
    id,
    runId,
    'running',
    token,
    reachedLimit ? `达到步数上限 (${MAX_TURNS})，输出收尾汇报` : '补充工具调用后总结回复',
  );
  deps.pushSession(id);
  return finalText;
}

export function handleLoopError(params: {
  err: unknown;
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  deps: AgentLoopDeps;
}): void {
  const { err, sessionId: id, runId, token, active, deps } = params;
  const preemptedByHuman = err instanceof ScreenLeasePreemptedError || screenLease.isPreemptedFor(id);
  if (preemptedByHuman) {
    const reason =
      screenLease.getState().pauseReason ||
      (err instanceof Error ? err.message : '检测到你接管了鼠标/键盘，已立即原子暂停电脑操控');
    for (const [msgId, partial] of active.liveText.entries()) {
      sessionStore.updateMessage(
        msgId,
        partial.trim() || '检测到你正在操作电脑，已立即暂停执行并销毁本轮临时截图。',
        'aborted',
      );
    }
    sessionStore.checkpoint(id, runId, 'waiting_screen_lease', token, `屏幕租约原子暂停：${reason.slice(0, 60)}`, {
      kind: 'screen_lease_preempted',
      reason,
    });
    sessionStore.releaseLock(id, token, 'waiting_screen_lease');
    deps.clearActiveRun(id);
    deps.onWorkerLifecycle?.(id, { state: 'needs_human', reason });
    screenLease.release(id, { preserveIfPaused: true });
    deps.pushSession(id);
    deps.emitGlobal({ type: 'agents_changed' });
    return;
  }

  const aborted = active.abort.signal.aborted;
  const errMsg = err instanceof Error ? err.message : '执行失败';

  for (const [msgId, partial] of active.liveText.entries()) {
    const final = aborted
      ? partial || '（已停止生成）'
      : `${partial}${partial ? '\n\n' : ''}[异常] ${errMsg}`;
    sessionStore.updateMessage(msgId, final, aborted ? 'aborted' : 'error');
  }
  // 无论手动中止还是运行报错，均清空内存中未消费的临时插话队列，防止下次新话题意外串入旧队列消息
  deps.clearQueue(id);

  const status = aborted ? 'idle' : 'error';
  sessionStore.checkpoint(id, runId, status, token, aborted ? '手动停止' : errMsg.slice(0, 80));
  sessionStore.releaseLock(id, token, status);
  deps.clearActiveRun(id);
  deps.onWorkerLifecycle?.(id, aborted ? { state: 'aborted' } : { state: 'failed', reason: errMsg });
  if (!aborted) deps.emit(id, { type: 'error', sessionId: id, message: errMsg });
  deps.pushSession(id);
  deps.emitGlobal({ type: 'agents_changed' });
}
