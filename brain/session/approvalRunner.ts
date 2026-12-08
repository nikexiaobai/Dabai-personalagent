import { randomUUID } from 'node:crypto';
import type { AgentProfile, ApprovalRequest, ToolCallRecord } from '@dabai/shared';
import { toolMap } from '../tools/registry.ts';
import { normalizeToolOutput, type ToolImageAttachment } from '../tools/types.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { verifyApprovalForExecution } from '../vault/approval.ts';
import { executeAgentLoop } from './agentLoop.ts';
import { isScreenControlTool, screenLease } from './screenLease.ts';
import { MAX_TURN_VISION_IMAGES, type ActiveRun, type AgentLoopDeps } from './types.ts';

export interface ApprovalRunnerDeps extends AgentLoopDeps {
  setActiveRun: (sessionId: string, run: ActiveRun) => void;
}

function patchOriginalToolCall(approval: ApprovalRequest, patch: Partial<ToolCallRecord>): void {
  const msg = sessionStore.getMessage(approval.messageId);
  if (!msg) return;
  const nextTools = (msg.toolCalls ?? []).map((t) =>
    t.id === approval.toolCallId ? { ...t, ...patch } : t,
  );
  sessionStore.updateMessage(msg.id, msg.content, 'done', nextTools);
}

export function abortPendingApproval(
  sessionId: string,
  deps: Pick<AgentLoopDeps, 'pushSession' | 'emitGlobal' | 'onWorkerLifecycle'>,
): boolean {
  const pending = sessionStore.getPendingApprovalForSession(sessionId);
  if (!pending) return false;

  sessionStore.resolveApproval(pending.id, 'rejected', '用户中止待审批任务');
  patchOriginalToolCall(pending, { status: 'rejected', result: '用户已取消该高危操作' });
  sessionStore.releaseLock(sessionId, sessionStore.getDetail(sessionId)?.fencingToken ?? 0, 'idle');
  deps.onWorkerLifecycle?.(sessionId, { state: 'aborted' });
  deps.pushSession(sessionId);
  deps.emitGlobal({ type: 'agents_changed' });
  return true;
}

async function executeApprovedAndResume(
  sessionId: string,
  runId: string,
  token: number,
  active: ActiveRun,
  approval: ApprovalRequest,
  agent: AgentProfile | null,
  deps: AgentLoopDeps,
): Promise<void> {
  const def = toolMap.get(approval.toolName);
  patchOriginalToolCall(approval, { status: 'running' });
  sessionStore.checkpoint(sessionId, runId, 'running', token, `审批通过，执行 ${approval.toolName} [L3]`, {
    kind: 'tool_intent',
    approvalId: approval.id,
    toolCallId: approval.toolCallId,
    toolName: approval.toolName,
    riskTier: approval.riskTier,
    argsHash: approval.argsHash,
  });
  deps.pushSession(sessionId);

  const t0 = Date.now();
  let status: 'success' | 'error' = 'success';
  let resultText = '';
  let resultImages: ToolImageAttachment[] = [];
  const usesScreen = Boolean(def && isScreenControlTool(approval.toolName));
  try {
    if (!def) throw new Error(`工具 ${approval.toolName} 不存在`);
    if (usesScreen) {
      screenLease.acquire(sessionId, agent?.name ?? '大白', () => {
        active.abort.abort();
      });
      screenLease.beginAgentAction(sessionId);
    }
    try {
      const out = normalizeToolOutput(await def.execute(approval.args, { sessionId, agentId: agent?.id ?? 'dabai' }));
      resultText = out.text;
      resultImages = out.images.slice(0, MAX_TURN_VISION_IMAGES);
    } finally {
      if (usesScreen) screenLease.endAgentAction(sessionId);
    }
  } catch (e) {
    status = 'error';
    resultText = e instanceof Error ? e.message : '高危工具执行失败';
  }
  const durationMs = Date.now() - t0;

  patchOriginalToolCall(approval, { status, result: resultText, durationMs });
  sessionStore.checkpoint(sessionId, runId, 'running', token, `完成已审批工具 ${approval.toolName} (${status})`, {
    kind: 'tool_result',
    approvalId: approval.id,
    toolCallId: approval.toolCallId,
    toolName: approval.toolName,
    status,
    durationMs,
  });
  deps.pushSession(sessionId);

  const resumePrompt = `[系统回执] 你发起的 L3 高危工具 ${approval.toolName} 已获用户批准并执行完毕（状态：${status}），结果：${resultText}。请向用户简洁汇报结果或继续后续步骤。`;
  await executeAgentLoop(
    {
      sessionId,
      runId,
      token,
      active,
      initialUserText: resumePrompt,
      isFirstTurn: false,
      agent,
      notifyOnFinish: false,
      ephemeralContinuation: resumePrompt,
      ephemeralImages: resultImages,
    },
    deps,
  );
}

export async function resolveApprovalAction(
  params: { approvalId: string; decision: 'approve' | 'reject'; note?: string },
  deps: ApprovalRunnerDeps,
): Promise<{ approval: ApprovalRequest; resumed: boolean }> {
  const { approvalId, decision, note } = params;
  const existing = sessionStore.getApproval(approvalId);
  if (!existing) throw new Error('审批单不存在');

  const sessionId = existing.sessionId;
  const token = sessionStore.acquireLock(sessionId, deps.owner);
  if (token === null) throw new Error('当前会话正忙，请稍后再试');

  const fresh = sessionStore.getApproval(approvalId);
  if (!fresh) {
    sessionStore.releaseLock(sessionId, token, 'idle');
    throw new Error('审批单不存在');
  }

  const agent = sessionStore.getAgent(fresh.agentId);

  if (decision === 'reject') {
    const rejectNote = note?.trim() || '用户拒绝执行';
    const resolved = sessionStore.resolveApproval(approvalId, 'rejected', rejectNote);
    if (!resolved) {
      sessionStore.releaseLock(sessionId, token, 'idle');
      throw new Error('审批单已处理或已过期');
    }
    patchOriginalToolCall(fresh, { status: 'rejected', result: `用户已拒绝该高危操作：${rejectNote}` });
    const runId = `apr-rej-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(sessionId, runId, 'running', token, `用户拒绝高危工具 ${fresh.toolName}`, {
      kind: 'approval_rejected',
      approvalId,
      toolName: fresh.toolName,
    });

    const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
    deps.setActiveRun(sessionId, active);
    deps.pushSession(sessionId);
    deps.emitGlobal({ type: 'agents_changed' });

    const resumePrompt = `[系统回执] 用户拒绝了你发起的 L3 高危工具 ${fresh.toolName}（原因：${rejectNote}）。请尊重用户决定，不要重试该操作，向用户简洁确认或提供替代建议。`;
    void executeAgentLoop(
      {
        sessionId,
        runId,
        token,
        active,
        initialUserText: resumePrompt,
        isFirstTurn: false,
        agent,
        notifyOnFinish: false,
        ephemeralContinuation: resumePrompt,
      },
      deps,
    );
    return { approval: sessionStore.getApproval(approvalId)!, resumed: true };
  }

  // 批准前强校验：未过期 + SHA-256 参数摘要一致 + 实时角色权限重算
  const check = verifyApprovalForExecution(fresh, agent, toolMap);
  if (!check.ok) {
    sessionStore.resolveApproval(approvalId, check.expired ? 'expired' : 'rejected', check.reason);
    patchOriginalToolCall(fresh, { status: 'error', result: check.reason });
    sessionStore.releaseLock(sessionId, token, 'idle');
    deps.pushSession(sessionId);
    deps.emitGlobal({ type: 'agents_changed' });
    throw new Error(check.reason || '审批校验未通过');
  }

  const resolved = sessionStore.resolveApproval(approvalId, 'approved', note?.trim() || '用户已批准');
  if (!resolved) {
    sessionStore.releaseLock(sessionId, token, 'idle');
    throw new Error('审批单已处理或已过期');
  }

  const runId = `apr-run-${randomUUID().slice(0, 8)}`;
  const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
  deps.setActiveRun(sessionId, active);
  deps.pushSession(sessionId);
  deps.emitGlobal({ type: 'agents_changed' });

  void executeApprovedAndResume(sessionId, runId, token, active, fresh, agent, deps);
  return { approval: sessionStore.getApproval(approvalId)!, resumed: true };
}
