import { randomUUID } from 'node:crypto';
import type { GlobalEvent } from '@dabai/shared';
import { sessionStore } from '../storage/sessionStore.ts';
import { executeAgentLoop } from './agentLoop.ts';
import { screenLease } from './screenLease.ts';
import type { ActiveRun, AgentLoopDeps, WorkerLifecycleEvent } from './types.ts';

export interface ScreenResumeDeps {
  owner: string;
  isSessionRunning: (sessionId: string) => boolean;
  setActiveRun: (sessionId: string, run: ActiveRun) => void;
  markSandboxActive: (sandboxId?: string | null) => void;
  syncWorkerResumed: (sessionId: string, summary: string) => void;
  pushSession: (sessionId: string) => void;
  emitGlobal: (event: GlobalEvent) => void;
  loopDeps: () => AgentLoopDeps;
}

export function abortWaitingScreenLease(
  sessionId: string,
  deps: Pick<ScreenResumeDeps, 'pushSession' | 'emitGlobal'> & {
    onWorkerLifecycle?: (sessionId: string, ev: WorkerLifecycleEvent) => void;
  },
): boolean {
  const detail = sessionStore.getDetail(sessionId);
  if (detail?.status !== 'waiting_screen_lease' && !screenLease.isPreemptedFor(sessionId)) {
    return false;
  }
  screenLease.release(sessionId);
  sessionStore.releaseLock(sessionId, detail?.fencingToken ?? 0, 'idle');
  deps.onWorkerLifecycle?.(sessionId, { state: 'aborted' });
  deps.pushSession(sessionId);
  deps.emitGlobal({ type: 'agents_changed' });
  return true;
}

export function resumeScreenLeaseAction(sessionId: string | undefined, deps: ScreenResumeDeps) {
  const { resumedSessionId } = screenLease.resume(sessionId);
  const targetId = resumedSessionId || sessionId || null;
  if (!targetId) {
    return { resumed: false, sessionId: null, lease: screenLease.getState() };
  }
  const detail = sessionStore.getDetail(targetId);
  if (!detail || deps.isSessionRunning(targetId)) {
    return { resumed: false, sessionId: targetId, lease: screenLease.getState() };
  }
  // 严防非暂停态会话（特别是 awaiting_approval 会话）被误调用 resume 接口绕过 L3 审批闸门
  if (sessionStore.getPendingApprovalForSession(targetId)) {
    throw new Error('当前会话有待审批的高危操作，请先完成审批后再恢复屏幕操控');
  }
  if (!resumedSessionId && detail.status !== 'waiting_screen_lease') {
    return { resumed: false, sessionId: targetId, lease: screenLease.getState() };
  }

  const token = sessionStore.acquireLock(targetId, deps.owner);
  if (token === null) {
    throw new Error('当前会话正忙，无法立即归还屏幕续跑');
  }

  const agent = sessionStore.getAgent(detail.agentId || 'dabai');
  const runId = `lease-res-${randomUUID().slice(0, 8)}`;
  sessionStore.checkpoint(targetId, runId, 'running', token, '用户归还屏幕控制权，从断点原位续跑', {
    kind: 'screen_lease_resumed',
  });

  const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
  deps.setActiveRun(targetId, active);
  deps.markSandboxActive(detail.sandboxId);
  deps.syncWorkerResumed(targetId, '用户已归还屏幕控制权，Worker 原位恢复执行');
  deps.pushSession(targetId);
  deps.emitGlobal({ type: 'agents_changed' });

  const resumePrompt =
    '[系统提示] 用户已归还屏幕控制权，请先快速核对当前界面状态，然后从上次暂停处继续完成剩余任务。';
  void executeAgentLoop(
    {
      sessionId: targetId,
      runId,
      token,
      active,
      initialUserText: resumePrompt,
      isFirstTurn: false,
      agent,
      notifyOnFinish: false,
      ephemeralContinuation: resumePrompt,
    },
    deps.loopDeps(),
  );

  return { resumed: true, sessionId: targetId, lease: screenLease.getState() };
}
