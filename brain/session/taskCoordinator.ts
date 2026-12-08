import type {
  CreateTaskRequest,
  GlobalEvent,
  TaskItem,
  TaskStatus,
  UpdateTaskRequest,
} from '@dabai/shared';
import { sessionStore } from '../storage/sessionStore.ts';
import type { WorkerLifecycleEvent } from './types.ts';

export interface TaskCoordinatorDeps {
  isSessionRunning: (sessionId: string) => boolean;
  startWorkerRun: (sessionId: string, prompt: string) => void;
  abortSession: (sessionId: string) => boolean;
  removeSession: (sessionId: string) => boolean;
  hasSessionViewer: (sessionId: string) => boolean;
  emitGlobal: (event: GlobalEvent) => void;
}

/**
 * Super-Agent 待办任务与后台 Worker 协调器：
 * 负责任务 CRUD、派单创建 Worker 会话、手动中止以及 Worker 生命周期状态回写
 */
export class TaskCoordinator {
  private readonly deps: TaskCoordinatorDeps;

  constructor(deps: TaskCoordinatorDeps) {
    this.deps = deps;
  }

  listTasks(filter?: { status?: TaskStatus; q?: string }): TaskItem[] {
    return sessionStore.listTasks(filter);
  }

  getTask(id: string): TaskItem | null {
    return sessionStore.getTask(id);
  }

  createTask(req: CreateTaskRequest): TaskItem {
    const task = sessionStore.createTask(req);
    if (req.dispatchNow) {
      return this.dispatchTask(task.id);
    }
    this.deps.emitGlobal({ type: 'tasks_changed' });
    return task;
  }

  updateTask(id: string, req: UpdateTaskRequest): TaskItem | null {
    const existing = sessionStore.getTask(id);
    if (!existing) return null;
    if (
      req.status &&
      (req.status === 'done' || req.status === 'todo') &&
      (existing.status === 'working' || existing.status === 'needs_human') &&
      existing.workerSessionId
    ) {
      this.deps.abortSession(existing.workerSessionId);
    }
    const task = sessionStore.updateTask(id, req);
    if (task) this.deps.emitGlobal({ type: 'tasks_changed' });
    return task;
  }

  dispatchTask(id: string): TaskItem {
    const task = sessionStore.getTask(id);
    if (!task) throw new Error('任务不存在');
    const workerSessionId = task.workerSessionId || `worker-${task.id}`;
    if (this.deps.isSessionRunning(workerSessionId)) {
      throw new Error('该任务正在后台执行中，无需重复派发');
    }

    const assigneeId = task.assigneeAgentId || 'dabai';
    if (!sessionStore.getDetail(workerSessionId)) {
      sessionStore.create(`Worker · ${task.title.slice(0, 22)}`, workerSessionId, assigneeId);
    }

    const updated = sessionStore.setTaskWorkerState(task.id, {
      kind: 'agent',
      status: 'working',
      workerSessionId,
      attentionReason: null,
      timelineEntry: {
        kind: 'dispatched',
        summary: `已派发独立后台 Worker（${workerSessionId}）异步执行`,
      },
    })!;

    this.deps.emitGlobal({ type: 'tasks_changed' });
    this.deps.emitGlobal({ type: 'agents_changed' });

    const lines = [
      `[Super-Agent 后台任务工单 · ${task.id}]`,
      `任务目标：${task.title}`,
    ];
    if (task.mandate?.trim()) lines.push(`执行要求与边界（Mandate）：\n${task.mandate.trim()}`);
    if (task.notes?.trim()) lines.push(`补充备注：\n${task.notes.trim()}`);
    if (task.dueAt) lines.push(`期望截止时间：${task.dueAt}`);
    lines.push(
      '请作为独立后台 Worker 自主推进并完成此任务，完成后输出结构化的最终交付结论（会自动同步回任务控制台）。',
    );

    try {
      this.deps.startWorkerRun(workerSessionId, lines.join('\n\n'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : '启动后台 Worker 失败';
      const failed = sessionStore.setTaskWorkerState(task.id, {
        status: 'failed',
        attentionReason: msg,
        timelineEntry: { kind: 'failed', summary: `派发失败：${msg}` },
      })!;
      this.deps.emitGlobal({ type: 'tasks_changed' });
      return failed;
    }

    return updated;
  }

  stopTask(id: string): TaskItem | null {
    const task = sessionStore.getTask(id);
    if (!task) return null;
    if (task.status === 'done') return task;
    const wasRunning = Boolean(task.workerSessionId && this.deps.isSessionRunning(task.workerSessionId));
    if (task.workerSessionId) {
      this.deps.abortSession(task.workerSessionId);
    }
    if (wasRunning) {
      // 运行中 Worker 的 abort 会触发 handleWorkerLifecycle({ state: 'aborted' }) 写入停止时间线，避免重复写两条
      return sessionStore.getTask(id);
    }
    const updated = sessionStore.setTaskWorkerState(id, {
      status: 'todo',
      attentionReason: null,
      timelineEntry: { kind: 'status_changed', summary: '已手动停止后台 Worker 执行' },
    });
    this.deps.emitGlobal({ type: 'tasks_changed' });
    return updated;
  }

  deleteTask(id: string): boolean {
    const existing = sessionStore.getTask(id);
    if (!existing) return false;
    if (existing.workerSessionId) {
      this.deps.removeSession(existing.workerSessionId);
    }
    const deleted = sessionStore.deleteTask(id);
    if (deleted) this.deps.emitGlobal({ type: 'tasks_changed' });
    return deleted;
  }

  clearCompletedTasks(): number {
    const completed = sessionStore.listTasks({ status: 'done' });
    for (const t of completed) {
      if (t.workerSessionId) this.deps.removeSession(t.workerSessionId);
    }
    const cleared = sessionStore.clearCompletedTasks();
    if (cleared > 0) this.deps.emitGlobal({ type: 'tasks_changed' });
    return cleared;
  }

  syncWorkerResumed(sessionId: string, summary: string): void {
    if (!sessionId.startsWith('worker-')) return;
    const task = sessionStore.getTaskByWorkerSession(sessionId);
    if (!task) return;
    sessionStore.setTaskWorkerState(task.id, {
      status: 'working',
      attentionReason: null,
      timelineEntry: { kind: 'status_changed', summary },
    });
    this.deps.emitGlobal({ type: 'tasks_changed' });
  }

  handleWorkerLifecycle(sessionId: string, ev: WorkerLifecycleEvent): void {
    if (!sessionId.startsWith('worker-')) return;
    const task = sessionStore.getTaskByWorkerSession(sessionId);
    if (!task) return;

    if (ev.state === 'needs_human') {
      sessionStore.setTaskWorkerState(task.id, {
        status: 'needs_human',
        attentionReason: ev.reason,
        timelineEntry: { kind: 'needs_human', summary: ev.reason },
      });
      this.deps.emitGlobal({ type: 'tasks_changed' });
      return;
    }

    if (ev.state === 'done') {
      const cleanSummary = ev.summary.trim().slice(0, 1600) || '后台任务已执行完成。';
      const updated = sessionStore.setTaskWorkerState(task.id, {
        status: 'done',
        attentionReason: null,
        resultSummary: cleanSummary,
        timelineEntry: { kind: 'completed', summary: '后台 Worker 已完成交付并写回摘要' },
      });
      this.deps.emitGlobal({ type: 'tasks_changed' });
      if (updated && !this.deps.hasSessionViewer(sessionId)) {
        const agent = sessionStore.getAgent(updated.assigneeAgentId || 'dabai');
        this.deps.emitGlobal({
          type: 'agent_notification',
          agentId: agent?.id ?? 'dabai',
          agentName: `任务完成 · ${updated.title}`,
          avatar: agent?.avatar ?? 'dabai',
          sessionId,
          preview: cleanSummary.replace(/\s+/g, ' ').slice(0, 120),
          createdAt: new Date().toISOString(),
        });
      }
      return;
    }

    if (ev.state === 'failed') {
      sessionStore.setTaskWorkerState(task.id, {
        status: 'failed',
        attentionReason: ev.reason,
        timelineEntry: { kind: 'failed', summary: `执行异常：${ev.reason.slice(0, 120)}` },
      });
      this.deps.emitGlobal({ type: 'tasks_changed' });
      return;
    }

    if (ev.state === 'aborted') {
      sessionStore.setTaskWorkerState(task.id, {
        status: 'todo',
        attentionReason: null,
        timelineEntry: { kind: 'status_changed', summary: '后台 Worker 已手动停止' },
      });
      this.deps.emitGlobal({ type: 'tasks_changed' });
    }
  }
}
