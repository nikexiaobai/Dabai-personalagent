import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  AgentProfile,
  ApprovalRequest,
  CreateTaskRequest,
  DeliveryMode,
  GlobalEvent,
  MessageAttachment,
  PromptAttachmentInput,
  PromptMode,
  SendPromptResponse,
  SessionDetail,
  TaskItem,
  TaskStatus,
  UpdateTaskRequest,
  UpsertAgentRequest,
} from '@dabai/shared';
import { ensureMemoryStore, purgeAgentMemories } from '../memory/store.ts';
import { setTaskChangeNotifier, setTaskDispatcher, setTaskMutators } from '../tools/builtin/tasks.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { executeAgentLoop } from './agentLoop.ts';
import { abortPendingApproval, resolveApprovalAction } from './approvalRunner.ts';
import { buildDefaultPromptForAttachments, parsePromptAttachments } from './attachments.ts';
import { SessionEventBus } from './eventBus.ts';
import { PromptQueueStore } from './promptQueue.ts';
import { SandboxReaper } from './sandboxReaper.ts';
import { screenLease } from './screenLease.ts';
import { abortWaitingScreenLease, resumeScreenLeaseAction } from './screenResume.ts';
import { TaskCoordinator } from './taskCoordinator.ts';
import { SANDBOX_IDLE_PAUSE_MS, type ActiveRun, type AgentLoopDeps } from './types.ts';

/**
 * Pi Durable 运行时协调器（薄编排层）：
 * - 事件发布订阅交由 eventBus.ts
 * - 运行中插话队列交由 promptQueue.ts
 * - 沙箱空闲巡检/回收交由 sandboxReaper.ts
 * - 待办任务与后台 Worker 调度交由 taskCoordinator.ts
 * - 屏幕租约续跑与 L3 审批续跑分别交由 screenResume.ts / approvalRunner.ts
 * - 核心多轮 Agent Loop 交由 agentLoop.ts
 */
class SessionRuntime {
  private readonly owner = `brain-${process.pid}`;
  private readonly events = new SessionEventBus();
  private readonly queues = new PromptQueueStore();
  private readonly sandboxReaper = new SandboxReaper();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly inFlightPrompts = new Map<string, Promise<SendPromptResponse>>();
  private readonly tasks: TaskCoordinator;
  private started = false;

  /** 构造函数保持无副作用：import 本模块不会触碰数据库或注册全局回调 */
  constructor() {
    this.tasks = new TaskCoordinator({
      isSessionRunning: (sid) => this.runs.has(sid),
      startWorkerRun: (sid, prompt) => {
        this.startRun(sid, prompt, 'prompt', false);
      },
      abortSession: (sid) => this.abort(sid),
      removeSession: (sid) => this.remove(sid),
      hasSessionViewer: (sid) => this.events.hasSessionViewer(sid),
      emitGlobal: (ev) => this.events.emitGlobal(ev),
    });
  }

  /**
   * 显式启动（幂等）：初始化记忆与默认数据、崩溃恢复、注册屏幕租约与任务回调。
   * 由 brain/index.ts（或测试）在组装阶段调用一次。
   */
  start(): void {
    if (this.started) return;
    this.started = true;

    ensureMemoryStore();
    sessionStore.ensureDefaultAgents();
    const recovered = sessionStore.recoverOnStartup();
    if (recovered > 0) console.log(`[dabai-brain] 启动恢复了 ${recovered} 个中断会话`);
    const recoveredTasks = sessionStore.recoverStaleWorkingTasks();
    if (recoveredTasks > 0) console.log(`[dabai-brain] 回收了 ${recoveredTasks} 个中断的后台 Worker 任务`);
    sessionStore.pruneIdempotencyKeys();
    sessionStore.ensureDefault();

    screenLease.onChange((lease) => {
      this.events.emitGlobal({ type: 'screen_lease_changed', lease });
      if (lease.holderSessionId) {
        this.pushSession(lease.holderSessionId);
      }
    });

    setTaskChangeNotifier(() => {
      this.events.emitGlobal({ type: 'tasks_changed' });
    });
    setTaskDispatcher((taskId) => this.dispatchTask(taskId));
    setTaskMutators({
      updateTask: (taskId, req) => this.updateTask(taskId, req),
      deleteTask: (taskId) => this.deleteTask(taskId),
    });
  }

  // ---------- 待办任务与 Super-Agent Worker 调度 ----------
  listTasks = (filter?: { status?: TaskStatus; q?: string }): TaskItem[] => this.tasks.listTasks(filter);
  getTask = (id: string): TaskItem | null => this.tasks.getTask(id);
  createTask = (req: CreateTaskRequest): TaskItem => this.tasks.createTask(req);
  updateTask = (id: string, req: UpdateTaskRequest): TaskItem | null => this.tasks.updateTask(id, req);
  dispatchTask = (id: string): TaskItem => this.tasks.dispatchTask(id);
  stopTask = (id: string): TaskItem | null => this.tasks.stopTask(id);
  deleteTask = (id: string): boolean => this.tasks.deleteTask(id);
  clearCompletedTasks = (): number => this.tasks.clearCompletedTasks();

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
    purgeAgentMemories(id);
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

  triggerAgent(agentId: string, triggerMode: 'scheduled' | 'manual' = 'scheduled') {
    const agent = sessionStore.getAgent(agentId);
    if (!agent || !agent.sessionId) {
      throw new Error(`未找到可触发的专项角色：${agentId}`);
    }
    if (sessionStore.getPendingApprovalForSession(agent.sessionId)) {
      throw new Error('该助手当前有待审批的高危操作，请先在对话中完成审批');
    }
    if (triggerMode === 'scheduled' && sessionStore.isFrozenByAmbiguousSideEffect(agent.sessionId)) {
      throw new Error('该助手会话上次因未确认高危外部副作用冻结，禁止定时自动重试，请人工核对后手动继续');
    }

    const promptText =
      agent.schedule?.prompt?.trim() ||
      `请按你的角色职责（${agent.tagline || agent.name}）主动给我发一条最新提醒。`;

    const res = this.startRun(agent.sessionId, promptText, 'scheduled', true);
    if (triggerMode === 'scheduled') {
      sessionStore.markAgentTriggered(agentId, new Date().toISOString());
    }
    return res;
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

  emitGlobalEvent(ev: GlobalEvent): void {
    this.events.emitGlobal(ev);
  }

  abort(id: string): boolean {
    const run = this.runs.get(id);
    if (run) {
      screenLease.release(id);
      run.abort.abort();
      return true;
    }
    const eventCallbacks = {
      pushSession: (sid: string) => this.pushSession(sid),
      emitGlobal: (ev: GlobalEvent) => this.events.emitGlobal(ev),
      onWorkerLifecycle: (sid: string, ev: Parameters<TaskCoordinator['handleWorkerLifecycle']>[1]) =>
        this.tasks.handleWorkerLifecycle(sid, ev),
    };
    if (abortWaitingScreenLease(id, eventCallbacks)) return true;
    return abortPendingApproval(id, eventCallbacks);
  }

  // ---------- 屏幕租约（Screen Lease） ----------
  getScreenLease = () => screenLease.getState();

  preemptScreenLease(reason?: string) {
    return screenLease.preempt(reason || '你手动点击了接管，已立即原子暂停电脑操控');
  }

  resumeScreenLease(sessionId?: string) {
    return resumeScreenLeaseAction(sessionId, {
      owner: this.owner,
      isSessionRunning: (sid) => this.runs.has(sid),
      setActiveRun: (sid, run) => this.runs.set(sid, run),
      markSandboxActive: (sbId) => this.sandboxReaper.markActive(sbId),
      syncWorkerResumed: (sid, summary) => this.tasks.syncWorkerResumed(sid, summary),
      pushSession: (sid) => this.pushSession(sid),
      emitGlobal: (ev) => this.events.emitGlobal(ev),
      loopDeps: () => this.loopDeps(),
    });
  }

  // ---------- L3 高危审批 ----------
  listPendingApprovals = () => sessionStore.listPendingApprovals();

  async resolveApproval(
    approvalId: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<{ approval: ApprovalRequest; resumed: boolean }> {
    const res = await resolveApprovalAction(
      { approvalId, decision, note },
      {
        ...this.loopDeps(),
        setActiveRun: (sessionId, run) => this.runs.set(sessionId, run),
      },
    );
    if (res.resumed) {
      this.tasks.syncWorkerResumed(
        res.approval.sessionId,
        decision === 'approve' ? '你已批准高危操作，Worker 恢复执行' : '你已拒绝高危操作，Worker 继续收尾',
      );
    }
    return res;
  }

  // ---------- 对话触发与插话入队 ----------
  async prompt(
    id: string,
    rawContent: string,
    mode?: PromptMode,
    requestId?: string,
    rawAttachments?: PromptAttachmentInput[],
  ): Promise<SendPromptResponse> {
    const cleanReqId = requestId?.trim() || undefined;
    if (cleanReqId) {
      const cached = sessionStore.getIdempotent<SendPromptResponse>(cleanReqId);
      if (cached) return { ...cached, deduplicated: true };
      const inFlight = this.inFlightPrompts.get(cleanReqId);
      if (inFlight) return (await inFlight).deduplicated ? inFlight : inFlight.then((r) => ({ ...r, deduplicated: true }));
    }

    const executePrompt = async (): Promise<SendPromptResponse> => {
      if (!sessionStore.getDetail(id)) {
        throw new Error('会话不存在');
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
        const res: SendPromptResponse = { accepted: true, delivery };
        if (cleanReqId) sessionStore.saveIdempotent(cleanReqId, id, res);
        return res;
      }

      const res = this.startRun(id, content, 'prompt', false, cleanReqId, attachments);
      if (cleanReqId) sessionStore.saveIdempotent(cleanReqId, id, res);
      return res;
    };

    if (!cleanReqId) {
      return executePrompt();
    }

    const promise = executePrompt().finally(() => {
      this.inFlightPrompts.delete(cleanReqId);
    });
    this.inFlightPrompts.set(cleanReqId, promise);
    return promise;
  }

  // ---------- 沙箱巡检与优雅停机 ----------
  pruneIdempotencyKeys(maxAgeMs?: number): number {
    return sessionStore.pruneIdempotencyKeys(maxAgeMs);
  }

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
    this.inFlightPrompts.clear();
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
  ): SendPromptResponse {
    if (sessionStore.getPendingApprovalForSession(id)) {
      throw new Error('当前有待审批的高危操作，请先在对话中批准或拒绝后再发送新消息');
    }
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
      onWorkerLifecycle: (sid, ev) => this.tasks.handleWorkerLifecycle(sid, ev),
    };
  }
}

/** 全局单例（构造无副作用）；必须先调用 sessionRuntime.start() 再对外提供服务 */
export const sessionRuntime = new SessionRuntime();
