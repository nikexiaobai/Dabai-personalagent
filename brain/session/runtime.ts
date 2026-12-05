import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  AgentProfile,
  ApprovalRequest,
  DeliveryMode,
  GlobalEvent,
  MessageAttachment,
  PromptAttachmentInput,
  PromptMode,
  SessionDetail,
  UpsertAgentRequest,
} from '@dabai/shared';
import { ensureMemoryStore } from '../memory/store.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { executeAgentLoop } from './agentLoop.ts';
import { abortPendingApproval, resolveApprovalAction } from './approvalRunner.ts';
import { buildDefaultPromptForAttachments, parsePromptAttachments } from './attachments.ts';
import { SessionEventBus } from './eventBus.ts';
import { PromptQueueStore } from './promptQueue.ts';
import { SandboxReaper } from './sandboxReaper.ts';
import { screenLease } from './screenLease.ts';
import { SANDBOX_IDLE_PAUSE_MS, type ActiveRun, type AgentLoopDeps } from './types.ts';

/**
 * Pi Durable 运行时协调器（薄编排层）：
 * - 事件发布订阅交由 eventBus.ts
 * - 运行中插话队列交由 promptQueue.ts
 * - 沙箱空闲巡检/回收交由 sandboxReaper.ts
 * - 核心多轮 Agent Loop 与 L3 审批续跑分别交由 agentLoop.ts / approvalRunner.ts
 */
class SessionRuntime {
  private readonly owner = `brain-${process.pid}`;
  private readonly events = new SessionEventBus();
  private readonly queues = new PromptQueueStore();
  private readonly sandboxReaper = new SandboxReaper();
  private readonly runs = new Map<string, ActiveRun>();

  constructor() {
    ensureMemoryStore();
    sessionStore.ensureDefaultAgents();
    const recovered = sessionStore.recoverOnStartup();
    if (recovered > 0) console.log(`[dabai-brain] 启动恢复了 ${recovered} 个中断会话`);
    sessionStore.ensureDefault();

    screenLease.onChange((lease) => {
      this.events.emitGlobal({ type: 'screen_lease_changed', lease });
      if (lease.holderSessionId) {
        this.pushSession(lease.holderSessionId);
      }
    });
  }

  // ---------- 角色管理 ----------
  listAgents = () => sessionStore.listAgents();
  getAgent = (id: string) => sessionStore.getAgent(id);

  createAgent(req: UpsertAgentRequest): AgentProfile {
    const agent = sessionStore.createAgent(req);
    this.events.emitGlobal({ type: 'agents_changed' });
    return agent;
  }

  updateAgent(id: string, req: Partial<UpsertAgentRequest>): AgentProfile | null {
    const agent = sessionStore.updateAgent(id, req);
    if (agent) this.events.emitGlobal({ type: 'agents_changed' });
    return agent;
  }

  deleteAgent(id: string): boolean {
    const res = sessionStore.deleteAgent(id);
    if (!res.deleted) return false;
    if (res.sessionId) {
      this.abort(res.sessionId);
      this.sandboxReaper.destroyForSession(res.sessionId);
      this.queues.clear(res.sessionId);
      this.events.clearSession(res.sessionId);
    }
    this.events.emitGlobal({ type: 'agents_changed' });
    return true;
  }

  markAgentRead(id: string): void {
    sessionStore.clearAgentUnread(id);
    this.events.emitGlobal({ type: 'agents_changed' });
  }

  /**
   * 主动触发专项角色（定时调度到达时间 或 用户点击「立即试跑一次」）
   */
  triggerAgent(agentId: string, triggerMode: 'scheduled' | 'manual' = 'scheduled') {
    const agent = sessionStore.getAgent(agentId);
    if (!agent || !agent.sessionId) {
      throw new Error(`未找到可触发的专项角色：${agentId}`);
    }
    const promptText =
      agent.schedule?.prompt?.trim() ||
      `请按你的角色职责（${agent.tagline || agent.name}）主动给我发一条最新提醒。`;

    if (triggerMode === 'scheduled') {
      sessionStore.markAgentTriggered(agentId, new Date().toISOString());
    }

    return this.startRun(agent.sessionId, promptText, 'scheduled', true);
  }

  // ---------- 会话管理与事件订阅 ----------
  list = (agentId?: string) => sessionStore.list(agentId);
  create = (title?: string) => sessionStore.create(title?.trim() || '新对话', undefined, 'dabai');

  remove(id: string): boolean {
    this.abort(id);
    this.sandboxReaper.destroyForSession(id);
    this.queues.clear(id);
    this.events.clearSession(id);
    return sessionStore.remove(id);
  }

  getDetail(id: string): SessionDetail | null {
    const detail = sessionStore.getDetail(id, this.queues.list(id));
    if (!detail) return null;
    const active = this.runs.get(id);
    if (active) {
      detail.messages = detail.messages.map((m) =>
        active.liveText.has(m.id) ? { ...m, content: active.liveText.get(m.id)! } : m,
      );
    }
    detail.screenLease = screenLease.getState();
    return detail;
  }

  subscribe(id: string, fn: (e: AgentEvent) => void): () => void {
    const unsub = this.events.subscribeSession(id, fn);
    const snap = this.getDetail(id);
    if (snap) fn({ type: 'session', session: snap });
    return unsub;
  }

  subscribeGlobal(fn: (e: GlobalEvent) => void): () => void {
    return this.events.subscribeGlobal(fn);
  }

  abort(id: string): boolean {
    const run = this.runs.get(id);
    if (run) {
      screenLease.release(id);
      run.abort.abort();
      return true;
    }
    const detail = sessionStore.getDetail(id);
    if (detail?.status === 'waiting_screen_lease' || screenLease.isPreemptedFor(id)) {
      screenLease.release(id);
      sessionStore.releaseLock(id, detail?.fencingToken ?? 0, 'idle');
      this.pushSession(id);
      this.events.emitGlobal({ type: 'agents_changed' });
      return true;
    }
    return abortPendingApproval(id, {
      pushSession: (sid) => this.pushSession(sid),
      emitGlobal: (ev) => this.events.emitGlobal(ev),
    });
  }

  // ---------- 屏幕租约（Screen Lease） ----------
  getScreenLease = () => screenLease.getState();

  preemptScreenLease(reason?: string) {
    return screenLease.preempt(reason || '你手动点击了接管，已立即原子暂停电脑操控');
  }

  resumeScreenLease(sessionId?: string) {
    const { resumedSessionId } = screenLease.resume(sessionId);
    const targetId = resumedSessionId || sessionId || null;
    if (!targetId) {
      return { resumed: false, sessionId: null, lease: screenLease.getState() };
    }
    const detail = sessionStore.getDetail(targetId);
    if (!detail || this.runs.has(targetId)) {
      return { resumed: false, sessionId: targetId, lease: screenLease.getState() };
    }

    const token = sessionStore.acquireLock(targetId, this.owner);
    if (token === null) {
      throw new Error('当前会话正忙，无法立即归还屏幕续跑');
    }

    const agent = sessionStore.getAgent(detail.agentId || 'dabai');
    const runId = `lease-res-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(targetId, runId, 'running', token, '用户归还屏幕控制权，从断点原位续跑', {
      kind: 'screen_lease_resumed',
    });

    const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
    this.runs.set(targetId, active);
    this.sandboxReaper.markActive(detail.sandboxId);
    this.pushSession(targetId);
    this.events.emitGlobal({ type: 'agents_changed' });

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
      this.loopDeps(),
    );

    return { resumed: true, sessionId: targetId, lease: screenLease.getState() };
  }

  // ---------- L3 高危审批 ----------
  listPendingApprovals = () => sessionStore.listPendingApprovals();

  resolveApproval(
    approvalId: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<{ approval: ApprovalRequest; resumed: boolean }> {
    return resolveApprovalAction(
      { approvalId, decision, note },
      {
        ...this.loopDeps(),
        setActiveRun: (sessionId, run) => this.runs.set(sessionId, run),
      },
    );
  }

  // ---------- 对话触发与插话入队 ----------
  async prompt(
    id: string,
    rawContent: string,
    mode?: PromptMode,
    requestId?: string,
    rawAttachments?: PromptAttachmentInput[],
  ) {
    if (requestId) {
      const cached = sessionStore.getIdempotent<{ accepted: boolean; delivery: string; deduplicated?: boolean }>(requestId);
      if (cached) return { ...cached, deduplicated: true };
    }

    const attachments = await parsePromptAttachments(rawAttachments);
    const content = rawContent.trim() || buildDefaultPromptForAttachments(attachments);
    if (!content) throw new Error('消息和附件不能同时为空');
    if (sessionStore.getPendingApprovalForSession(id)) {
      throw new Error('当前有待审批的高危操作，请先在对话中批准或拒绝后再发送新消息');
    }

    // 若会话正处于屏幕租约暂停态，用户直接发新消息即视为接管后改口/继续，平滑释放暂停态
    if (screenLease.isPreemptedFor(id)) {
      screenLease.resume(id);
    }

    if (this.runs.has(id)) {
      const delivery: PromptMode = mode ?? 'steer';
      this.queues.enqueue(id, delivery, content, attachments);
      this.pushSession(id);
      const res = { accepted: true, delivery };
      if (requestId) sessionStore.saveIdempotent(requestId, id, res);
      return res;
    }

    const res = this.startRun(id, content, 'prompt', false, requestId, attachments);
    if (requestId) sessionStore.saveIdempotent(requestId, id, res);
    return res;
  }

  // ---------- 沙箱巡检与优雅停机 ----------
  reapIdleSandboxes(idleMs = SANDBOX_IDLE_PAUSE_MS): Promise<number> {
    return this.sandboxReaper.reapIdle((sessionId) => this.runs.has(sessionId), idleMs);
  }

  async shutdown(): Promise<void> {
    for (const [id, run] of this.runs.entries()) {
      screenLease.release(id);
      run.abort.abort();
      for (const [msgId, partial] of run.liveText.entries()) {
        sessionStore.updateMessage(msgId, partial || '（服务正在重启，已安全中止）', 'aborted');
      }
      sessionStore.checkpoint(id, run.runId, 'idle', run.token, '进程优雅停机并释放写锁');
      sessionStore.releaseLock(id, run.token, 'idle');
    }
    this.runs.clear();
    this.queues.clearAll();
    await this.sandboxReaper.pauseAllActive();
    sessionStore.close();
  }

  private startRun(
    id: string,
    content: string,
    deliveryMode: DeliveryMode,
    notifyOnFinish: boolean,
    requestId?: string,
    attachments?: MessageAttachment[],
  ) {
    const token = sessionStore.acquireLock(id, this.owner);
    if (token === null) throw new Error('当前会话正忙，请稍后再试');

    const detail = sessionStore.getDetail(id);
    const agent = sessionStore.getAgent(detail?.agentId || 'dabai');
    const isDefaultAgent = !agent || agent.isDefault;
    const isFirstTurn = Boolean(isDefaultAgent && detail && detail.messages.length === 0);

    if (isFirstTurn && detail?.title === '新对话') {
      sessionStore.setTitle(id, content.slice(0, 18));
    }

    sessionStore.addMessage(id, {
      id: `m-${randomUUID().slice(0, 8)}`,
      role: 'user',
      content,
      deliveryMode,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
    });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(id, runId, 'running', token, deliveryMode === 'scheduled' ? '定时主动触发执行' : '启动 Pi Agent Loop', {
      requestId,
      agentId: agent?.id ?? 'dabai',
    });

    const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
    this.runs.set(id, active);
    this.sandboxReaper.markActive(detail?.sandboxId);
    this.pushSession(id);
    this.events.emitGlobal({ type: 'agents_changed' });

    void executeAgentLoop(
      {
        sessionId: id,
        runId,
        token,
        active,
        initialUserText: content,
        isFirstTurn,
        agent,
        notifyOnFinish,
      },
      this.loopDeps(),
    );
    return { accepted: true, delivery: deliveryMode };
  }

  private pushSession(id: string): void {
    const detail = this.getDetail(id);
    if (detail) this.events.emitSession(id, { type: 'session', session: detail });
  }

  private loopDeps(): AgentLoopDeps {
    return {
      owner: this.owner,
      emit: (sid, ev) => this.events.emitSession(sid, ev),
      emitGlobal: (ev) => this.events.emitGlobal(ev),
      pushSession: (sid) => this.pushSession(sid),
      hasSessionViewer: (sid) => this.events.hasSessionViewer(sid),
      takeQueue: (sid, mode, onlyFirst) => this.queues.take(sid, mode, onlyFirst),
      clearQueue: (sid) => this.queues.clear(sid),
      clearActiveRun: (sid) => {
        this.runs.delete(sid);
      },
    };
  }
}

export const sessionRuntime = new SessionRuntime();
