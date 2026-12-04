import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  QueuedPrompt,
  SendPromptResponse,
  SessionDetail,
  SessionSummary,
} from '@dabai/shared';
import { skillRegistry } from '../skills/registry.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { runPiAgentLoop } from './agentLoop.ts';

type EventListener = (event: AgentEvent) => void;

interface ActiveRun {
  runId: string;
  fencingToken: number;
  ownerId: string;
  abortController: AbortController;
  liveTextByMessageId: Map<string, string>;
}

/**
 * Pi Stateful Session Runtime + Durable SQLite 协调层
 * - 后台独立推进 Agent Loop，与前端 SSE 连接完全解耦（刷新网页不中断生成）
 * - 管理每个会话的 Steering / Follow-Up 双队列与事件广播
 */
export class SessionRuntime {
  private readonly listeners = new Map<string, Set<EventListener>>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, QueuedPrompt[]>();
  private readonly ownerId = `brain-${process.pid}`;

  constructor() {
    const recovered = sessionStore.recoverStaleRunsOnStartup();
    if (recovered > 0) {
      console.log(`[dabai-brain] Pi Durable 崩溃恢复：已安全回收 ${recovered} 个异常中断会话`);
    }
    sessionStore.ensureDefaultSession();
  }

  listSessions(): SessionSummary[] {
    return sessionStore.listSessions();
  }

  createSession(title?: string): SessionSummary {
    return sessionStore.createSession(title?.trim() || '新对话');
  }

  deleteSession(sessionId: string): boolean {
    this.abort(sessionId);
    this.queues.delete(sessionId);
    this.listeners.delete(sessionId);
    return sessionStore.deleteSession(sessionId);
  }

  getSessionDetail(sessionId: string): SessionDetail | null {
    const queue = this.getQueue(sessionId);
    const detail = sessionStore.getSessionDetail(sessionId, queue);
    if (!detail) return null;

    // 合并正在流式生成中的内存增量文本，保证刷新页面立刻看到最新已吐出的字
    const active = this.activeRuns.get(sessionId);
    if (active) {
      detail.messages = detail.messages.map((m) => {
        const liveText = active.liveTextByMessageId.get(m.id);
        return liveText !== undefined ? { ...m, content: liveText } : m;
      });
    }

    return detail;
  }

  subscribe(sessionId: string, listener: EventListener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);

    // 订阅即推一份完整快照，前端刷新或重连直接对齐真相
    const snapshot = this.getSessionDetail(sessionId);
    if (snapshot) {
      listener({ type: 'snapshot', session: snapshot });
    }

    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  private emit(sessionId: string, event: AgentEvent): void {
    const active = this.activeRuns.get(sessionId);
    if (active) {
      if (event.type === 'message_created' && event.message.role === 'assistant') {
        active.liveTextByMessageId.set(event.message.id, event.message.content);
      } else if (event.type === 'message_delta') {
        const prev = active.liveTextByMessageId.get(event.messageId) ?? '';
        active.liveTextByMessageId.set(event.messageId, prev + event.text);
      } else if (event.type === 'message_end') {
        active.liveTextByMessageId.delete(event.message.id);
      }
    }

    const set = this.listeners.get(sessionId);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }

  private getQueue(sessionId: string): QueuedPrompt[] {
    return [...(this.queues.get(sessionId) ?? [])];
  }

  private setQueue(sessionId: string, next: QueuedPrompt[]): void {
    if (next.length === 0) {
      this.queues.delete(sessionId);
    } else {
      this.queues.set(sessionId, next);
    }
    this.emit(sessionId, { type: 'queue_updated', sessionId, queue: next });
  }

  private consumeSteering(sessionId: string): QueuedPrompt[] {
    const current = this.queues.get(sessionId) ?? [];
    const steering = current.filter((q) => q.mode === 'steer');
    if (steering.length === 0) return [];
    const remaining = current.filter((q) => q.mode !== 'steer');
    this.setQueue(sessionId, remaining);
    return steering;
  }

  private consumeNextFollowUp(sessionId: string): QueuedPrompt | null {
    const current = this.queues.get(sessionId) ?? [];
    const idx = current.findIndex((q) => q.mode === 'follow_up');
    if (idx === -1) return null;
    const [picked] = current.splice(idx, 1);
    this.setQueue(sessionId, [...current]);
    return picked;
  }

  /**
   * Pi 风格统一入口：
   * - 会话空闲：抢占 SQLite 单写者锁并启动后台 Agent Loop
   * - 会话运行中：按 mode 入队 steer（立刻纠偏）或 follow_up（排队跟进）
   */
  sendPrompt(
    sessionId: string,
    rawContent: string,
    mode?: 'steer' | 'follow_up',
  ): SendPromptResponse {
    const content = rawContent.trim();
    if (!content) {
      throw new Error('消息内容不能为空');
    }

    if (!sessionStore.getSessionRow(sessionId)) {
      sessionStore.createSession(content.slice(0, 16), sessionId);
    }

    // 正在运行中 → 进入 Pi 双队列
    if (this.activeRuns.has(sessionId)) {
      const delivery = mode ?? 'steer';
      const queued: QueuedPrompt = {
        id: `q-${randomUUID().slice(0, 8)}`,
        mode: delivery,
        content,
        createdAt: new Date().toISOString(),
      };
      const current = this.queues.get(sessionId) ?? [];
      this.setQueue(sessionId, [...current, queued]);

      return {
        accepted: true,
        delivery,
        sessionId,
        queuedId: queued.id,
      };
    }

    // 空闲态 → 获取跨进程单写者锁
    const lock = sessionStore.acquireLock(sessionId, this.ownerId);
    if (!lock.acquired) {
      throw new Error('该会话正被其他执行实例持有写锁，请稍后重试');
    }

    const existing = sessionStore.getSessionDetail(sessionId);
    if (existing && existing.messages.length === 0 && existing.title === '新对话') {
      sessionStore.updateSessionTitle(sessionId, content.slice(0, 18));
    }

    const userMessage = sessionStore.insertMessage(sessionId, {
      id: `m-${randomUUID().slice(0, 8)}`,
      role: 'user',
      content,
      status: 'done',
      deliveryMode: 'prompt',
    });

    const runId = `run-${randomUUID().slice(0, 8)}`;
    const cp = sessionStore.appendCheckpoint({
      sessionId,
      runId,
      state: 'running',
      fencingToken: lock.fencingToken,
      summary: '接收用户输入 · 获取单写者锁并启动 Pi Agent Loop',
      payload: { messageId: userMessage.id },
    });

    const abortController = new AbortController();
    this.activeRuns.set(sessionId, {
      runId,
      fencingToken: lock.fencingToken,
      ownerId: this.ownerId,
      abortController,
      liveTextByMessageId: new Map(),
    });

    this.emit(sessionId, { type: 'message_created', sessionId, message: userMessage });
    this.emit(sessionId, {
      type: 'agent_start',
      sessionId,
      runId,
      fencingToken: lock.fencingToken,
    });
    this.emit(sessionId, { type: 'checkpoint', sessionId, checkpoint: cp });

    // 后台独立推进，不绑定当前 HTTP 请求生命周期
    void this.executeRunInBackground(sessionId, runId, lock.fencingToken, abortController);

    return {
      accepted: true,
      delivery: 'prompt',
      sessionId,
      runId,
    };
  }

  private async executeRunInBackground(
    sessionId: string,
    runId: string,
    fencingToken: number,
    abortController: AbortController,
  ): Promise<void> {
    try {
      const result = await runPiAgentLoop({
        sessionId,
        runId,
        fencingToken,
        ownerId: this.ownerId,
        store: sessionStore,
        skills: skillRegistry,
        signal: abortController.signal,
        emit: (event) => this.emit(sessionId, event),
        consumeSteering: () => this.consumeSteering(sessionId),
        consumeNextFollowUp: () => this.consumeNextFollowUp(sessionId),
      });

      const cpDone = sessionStore.appendCheckpoint({
        sessionId,
        runId,
        state: 'completed',
        fencingToken,
        summary: 'Pi Agent Loop 完整收敛 · 释放单写者锁',
        payload: { finishReason: result.finishReason },
      });
      sessionStore.releaseLock(sessionId, fencingToken, 'completed');
      this.activeRuns.delete(sessionId);

      this.emit(sessionId, { type: 'checkpoint', sessionId, checkpoint: cpDone });
      this.emit(sessionId, {
        type: 'agent_end',
        sessionId,
        runId,
        status: 'completed',
        finishReason: result.finishReason,
      });
    } catch (err) {
      const active = this.activeRuns.get(sessionId);
      const isAborted = abortController.signal.aborted;

      // 将尚未完成的流式消息妥善落盘
      if (active) {
        for (const [msgId, partial] of active.liveTextByMessageId.entries()) {
          const text = isAborted
            ? partial || '（已手动停止生成）'
            : partial
              ? `${partial}\n\n[执行中断] ${err instanceof Error ? err.message : '未知错误'}`
              : `[执行异常] ${err instanceof Error ? err.message : '未知错误'}`;
          sessionStore.updateMessage(msgId, {
            content: text,
            status: isAborted ? 'aborted' : 'error',
          });
          this.emit(sessionId, {
            type: 'message_end',
            sessionId,
            message: {
              id: msgId,
              role: 'assistant',
              content: text,
              status: isAborted ? 'aborted' : 'error',
            },
          });
        }
      }

      const nextStatus = isAborted ? 'idle' : 'error';
      const errMsg = err instanceof Error ? err.message : '执行失败';

      const cpErr = sessionStore.appendCheckpoint({
        sessionId,
        runId,
        state: nextStatus,
        fencingToken,
        summary: isAborted ? '用户主动中止本次运行' : `运行异常中止：${errMsg.slice(0, 80)}`,
      });

      sessionStore.releaseLock(sessionId, fencingToken, nextStatus);
      this.activeRuns.delete(sessionId);
      if (isAborted) {
        this.setQueue(sessionId, []);
      }

      this.emit(sessionId, { type: 'checkpoint', sessionId, checkpoint: cpErr });
      if (!isAborted) {
        this.emit(sessionId, { type: 'error', sessionId, message: errMsg });
      }
      this.emit(sessionId, {
        type: 'agent_end',
        sessionId,
        runId,
        status: nextStatus,
        finishReason: isAborted ? 'aborted' : 'error',
      });
    }
  }

  abort(sessionId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) return false;
    active.abortController.abort();
    return true;
  }
}

export const sessionRuntime = new SessionRuntime();
