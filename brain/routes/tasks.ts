import {
  VALID_TASK_KINDS,
  VALID_TASK_PRIORITIES,
  VALID_TASK_STATUSES,
  type CreateTaskRequest,
  type TaskKind,
  type TaskPriority,
  type TaskStatus,
  type UpdateTaskRequest,
} from '@dabai/shared';
import { Hono } from 'hono';
import { sessionRuntime } from '../session/runtime.ts';

export const taskRoutes = new Hono();

taskRoutes.get('/', (c) => {
  const rawStatus = c.req.query('status');
  const status =
    rawStatus && VALID_TASK_STATUSES.includes(rawStatus as TaskStatus)
      ? (rawStatus as TaskStatus)
      : undefined;
  const q = c.req.query('q') || undefined;
  return c.json({ tasks: sessionRuntime.listTasks({ status, q }) });
});

taskRoutes.get('/:id', (c) => {
  const task = sessionRuntime.getTask(c.req.param('id'));
  return task ? c.json({ task }) : c.json({ error: '任务不存在' }, 404);
});

taskRoutes.post('/', async (c) => {
  const body = await c.req.json<Partial<CreateTaskRequest>>().catch(() => null);
  const title = body?.title?.trim() ?? '';
  if (!title) return c.json({ error: '任务标题不能为空' }, 400);
  if (title.length > 120) return c.json({ error: '任务标题不能超过 120 字符' }, 400);
  if (body?.priority !== undefined && !VALID_TASK_PRIORITIES.includes(body.priority as TaskPriority)) {
    return c.json({ error: `priority 仅支持 ${VALID_TASK_PRIORITIES.join(' / ')}` }, 400);
  }
  if (body?.kind !== undefined && !VALID_TASK_KINDS.includes(body.kind as TaskKind)) {
    return c.json({ error: `kind 仅支持 ${VALID_TASK_KINDS.join(' / ')}` }, 400);
  }
  try {
    const task = sessionRuntime.createTask({
      title,
      mandate: typeof body?.mandate === 'string' ? body.mandate.slice(0, 2000) : undefined,
      notes: typeof body?.notes === 'string' ? body.notes.slice(0, 1000) : undefined,
      kind: body?.kind,
      priority: body?.priority,
      triggerSource: body?.triggerSource ?? 'user_ui',
      dueAt: body?.dueAt ?? null,
      sourceSessionId: body?.sourceSessionId ?? null,
      assigneeAgentId: body?.assigneeAgentId ?? 'dabai',
      dispatchNow: Boolean(body?.dispatchNow),
    });
    return c.json({ task }, 201);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '创建任务失败' }, 409);
  }
});

taskRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Partial<UpdateTaskRequest>>().catch(() => null);
  if (!body) return c.json({ error: '请求体格式错误' }, 400);
  if (body.title !== undefined && (!body.title.trim() || body.title.trim().length > 120)) {
    return c.json({ error: '任务标题需在 1 ~ 120 字符之间' }, 400);
  }
  if (body.status !== undefined && !VALID_TASK_STATUSES.includes(body.status as TaskStatus)) {
    return c.json({ error: `status 仅支持 ${VALID_TASK_STATUSES.join(' / ')}` }, 400);
  }
  if (body.priority !== undefined && !VALID_TASK_PRIORITIES.includes(body.priority as TaskPriority)) {
    return c.json({ error: `priority 仅支持 ${VALID_TASK_PRIORITIES.join(' / ')}` }, 400);
  }
  const task = sessionRuntime.updateTask(id, body);
  return task ? c.json({ task }) : c.json({ error: '任务不存在' }, 404);
});

taskRoutes.post('/:id/dispatch', (c) => {
  try {
    const task = sessionRuntime.dispatchTask(c.req.param('id'));
    return c.json({ task });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '派发任务失败';
    return c.json({ error: msg }, msg.includes('不存在') ? 404 : 409);
  }
});

taskRoutes.post('/:id/stop', (c) => {
  const task = sessionRuntime.stopTask(c.req.param('id'));
  return task ? c.json({ task }) : c.json({ error: '任务不存在' }, 404);
});

taskRoutes.delete('/:id', (c) => {
  const deleted = sessionRuntime.deleteTask(c.req.param('id'));
  return deleted ? c.json({ deleted: true }) : c.json({ error: '任务不存在' }, 404);
});

taskRoutes.post('/clear-completed', (c) => {
  return c.json({ cleared: sessionRuntime.clearCompletedTasks() });
});
