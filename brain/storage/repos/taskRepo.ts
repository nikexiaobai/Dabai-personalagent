import { randomUUID } from 'node:crypto';
import type {
  CreateTaskRequest,
  TaskItem,
  TaskKind,
  TaskPriority,
  TaskStatus,
  TaskTimelineEntry,
  TaskTriggerSource,
  UpdateTaskRequest,
} from '@dabai/shared';
import { db, nowIso } from '../db.ts';

interface TaskRow {
  id: string;
  title: string;
  mandate: string;
  notes: string;
  kind: TaskKind;
  status: TaskStatus;
  priority: TaskPriority;
  trigger_source: TaskTriggerSource;
  due_at: string | null;
  source_session_id: string | null;
  worker_session_id: string | null;
  assignee_agent_id: string | null;
  attention_reason: string | null;
  result_summary: string | null;
  timeline_json: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

function parseTimeline(raw: string | null | undefined): TaskTimelineEntry[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? (arr as TaskTimelineEntry[]) : [];
  } catch {
    return [];
  }
}

function toTaskItem(r: TaskRow): TaskItem {
  return {
    id: r.id,
    title: r.title,
    mandate: r.mandate || undefined,
    notes: r.notes || undefined,
    kind: r.kind || 'manual',
    status: r.status,
    priority: r.priority,
    triggerSource: r.trigger_source || 'user_ui',
    dueAt: r.due_at,
    sourceSessionId: r.source_session_id,
    workerSessionId: r.worker_session_id,
    assigneeAgentId: r.assignee_agent_id || 'dabai',
    attentionReason: r.attention_reason,
    resultSummary: r.result_summary,
    timeline: parseTimeline(r.timeline_json),
    completedAt: r.completed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const TRIGGER_LABEL: Record<TaskTriggerSource, string> = {
  user_ui: '在任务面板创建',
  router_chat: '由大白主对话（Router）建单',
  scheduled: '由定时规则自动创建',
};

export interface TaskWorkerStatePatch {
  status?: TaskStatus;
  kind?: TaskKind;
  workerSessionId?: string | null;
  attentionReason?: string | null;
  resultSummary?: string | null;
  timelineEntry?: Omit<TaskTimelineEntry, 'at'>;
}

export const taskRepo = {
  /**
   * 按 Super-Agent 三问优先级排序：
   * 1. 需我拍板 (needs_human)  2. 后台执行中 (working)  3. 异常失败 (failed)
   * 4. 待办 (todo，按优先级与截止时间)  5. 已完成 (done，按完成时间倒序)
   */
  listTasks(filter?: { status?: TaskStatus; q?: string }): TaskItem[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.q?.trim()) {
      const like = `%${filter.q.trim()}%`;
      clauses.push('(title LIKE ? OR notes LIKE ? OR mandate LIKE ? OR result_summary LIKE ?)');
      params.push(like, like, like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT * FROM tasks ${where}
         ORDER BY
           CASE status
             WHEN 'needs_human' THEN 0
             WHEN 'working' THEN 1
             WHEN 'failed' THEN 2
             WHEN 'todo' THEN 3
             ELSE 4
           END ASC,
           CASE WHEN status = 'todo' THEN
             CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END
           ELSE 0 END ASC,
           CASE WHEN status = 'todo' AND due_at IS NOT NULL THEN 0 ELSE 1 END ASC,
           CASE WHEN status = 'todo' THEN due_at ELSE NULL END ASC,
           COALESCE(completed_at, updated_at) DESC`,
      )
      .all(...params) as unknown as TaskRow[];
    return rows.map(toTaskItem);
  },

  getTask(id: string): TaskItem | null {
    const row = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined;
    return row ? toTaskItem(row) : null;
  },

  getTaskByWorkerSession(workerSessionId: string): TaskItem | null {
    const row = db
      .prepare(`SELECT * FROM tasks WHERE worker_session_id = ? LIMIT 1`)
      .get(workerSessionId) as TaskRow | undefined;
    return row ? toTaskItem(row) : null;
  },

  findTaskByTitle(query: string, status?: TaskStatus): TaskItem | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const rows = taskRepo.listTasks({ status });
    const exact = rows.find((t) => t.title.toLowerCase() === trimmed.toLowerCase());
    if (exact) return exact;
    return rows.find((t) => t.title.toLowerCase().includes(trimmed.toLowerCase())) ?? null;
  },

  createTask(req: CreateTaskRequest): TaskItem {
    const title = req.title.trim();
    if (!title) throw new Error('任务标题不能为空');
    const id = `t-${randomUUID().slice(0, 8)}`;
    const ts = nowIso();
    const mandate = req.mandate?.trim() ?? '';
    const notes = req.notes?.trim() ?? '';
    const kind: TaskKind = req.kind ?? (req.dispatchNow ? 'agent' : 'manual');
    const priority: TaskPriority = req.priority ?? 'medium';
    const triggerSource: TaskTriggerSource = req.triggerSource ?? 'user_ui';
    const dueAt = req.dueAt?.trim() || null;
    const sourceSessionId = req.sourceSessionId?.trim() || null;
    const assigneeAgentId = req.assigneeAgentId?.trim() || 'dabai';

    const timeline: TaskTimelineEntry[] = [
      {
        at: ts,
        kind: 'created',
        summary: `${TRIGGER_LABEL[triggerSource]}${kind === 'agent' ? '（后台 Worker 模式）' : '（个人待办）'}`,
      },
    ];

    db.prepare(
      `INSERT INTO tasks (
         id, title, mandate, notes, kind, status, priority, trigger_source,
         due_at, source_session_id, worker_session_id, assignee_agent_id,
         attention_reason, result_summary, timeline_json, completed_at, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, NULL, ?, ?)`,
    ).run(
      id,
      title,
      mandate,
      notes,
      kind,
      priority,
      triggerSource,
      dueAt,
      sourceSessionId,
      assigneeAgentId,
      JSON.stringify(timeline),
      ts,
      ts,
    );

    return taskRepo.getTask(id)!;
  },

  updateTask(id: string, req: UpdateTaskRequest): TaskItem | null {
    const cur = taskRepo.getTask(id);
    if (!cur) return null;
    const ts = nowIso();

    const nextTitle = req.title !== undefined ? req.title.trim() : cur.title;
    if (!nextTitle) throw new Error('任务标题不能为空');
    const nextMandate = req.mandate !== undefined ? req.mandate.trim() : (cur.mandate ?? '');
    const nextNotes = req.notes !== undefined ? req.notes.trim() : (cur.notes ?? '');
    const nextStatus: TaskStatus = req.status ?? cur.status;
    const nextPriority: TaskPriority = req.priority ?? cur.priority;
    const nextDueAt = req.dueAt !== undefined ? (req.dueAt?.trim() || null) : (cur.dueAt ?? null);
    const nextAssignee =
      req.assigneeAgentId !== undefined
        ? (req.assigneeAgentId?.trim() || 'dabai')
        : (cur.assigneeAgentId ?? 'dabai');

    const nextCompletedAt =
      nextStatus === 'done'
        ? cur.status === 'done'
          ? cur.completedAt ?? ts
          : ts
        : null;
    const nextAttentionReason =
      nextStatus === 'todo' || nextStatus === 'done' || nextStatus === 'working'
        ? null
        : (cur.attentionReason ?? null);

    const timeline = [...cur.timeline];
    if (req.status && req.status !== cur.status) {
      timeline.push({
        at: ts,
        kind: req.status === 'done' ? 'completed' : 'status_changed',
        summary: req.status === 'done' ? '已标记为完成' : `状态切换为 ${req.status}`,
      });
    }

    db.prepare(
      `UPDATE tasks
       SET title = ?, mandate = ?, notes = ?, status = ?, priority = ?, due_at = ?,
           assignee_agent_id = ?, attention_reason = ?, timeline_json = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextTitle,
      nextMandate,
      nextNotes,
      nextStatus,
      nextPriority,
      nextDueAt,
      nextAssignee,
      nextAttentionReason,
      JSON.stringify(timeline.slice(-40)),
      nextCompletedAt,
      ts,
      id,
    );

    return taskRepo.getTask(id);
  },

  setTaskWorkerState(id: string, patch: TaskWorkerStatePatch): TaskItem | null {
    const cur = taskRepo.getTask(id);
    if (!cur) return null;
    const ts = nowIso();

    const nextStatus: TaskStatus = patch.status ?? cur.status;
    const nextKind: TaskKind = patch.kind ?? cur.kind;
    const nextWorkerId =
      patch.workerSessionId !== undefined ? patch.workerSessionId : (cur.workerSessionId ?? null);
    const nextAttention =
      patch.attentionReason !== undefined ? patch.attentionReason : (cur.attentionReason ?? null);
    const nextResult =
      patch.resultSummary !== undefined ? patch.resultSummary : (cur.resultSummary ?? null);
    const nextCompletedAt =
      nextStatus === 'done'
        ? cur.completedAt ?? ts
        : nextStatus === 'working' || nextStatus === 'todo'
          ? null
          : cur.completedAt ?? null;

    const timeline = [...cur.timeline];
    if (patch.timelineEntry) {
      timeline.push({ at: ts, ...patch.timelineEntry });
    }

    db.prepare(
      `UPDATE tasks
       SET kind = ?, status = ?, worker_session_id = ?, attention_reason = ?,
           result_summary = ?, timeline_json = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextKind,
      nextStatus,
      nextWorkerId,
      nextAttention,
      nextResult,
      JSON.stringify(timeline.slice(-40)),
      nextCompletedAt,
      ts,
      id,
    );

    return taskRepo.getTask(id);
  },

  recoverStaleWorkingTasks(): number {
    const rows = db
      .prepare(`SELECT id FROM tasks WHERE status = 'working'`)
      .all() as Array<{ id: string }>;
    for (const r of rows) {
      taskRepo.setTaskWorkerState(r.id, {
        status: 'failed',
        attentionReason: '上次服务重启导致后台 Worker 中断，可点击「重新执行」继续推进',
        timelineEntry: {
          kind: 'failed',
          summary: '服务重启回收中断的后台 Worker，等待重试',
        },
      });
    }
    return rows.length;
  },

  deleteTask(id: string): boolean {
    return Number(db.prepare(`DELETE FROM tasks WHERE id = ?`).run(id).changes) > 0;
  },

  clearCompletedTasks(): number {
    return Number(db.prepare(`DELETE FROM tasks WHERE status = 'done'`).run().changes);
  },
};
