import type { ResolveApprovalRequest } from '@dabai/shared';
import { Hono } from 'hono';
import { sessionRuntime } from '../session/runtime.ts';

export const approvalRoutes = new Hono();

approvalRoutes.get('/', (c) => c.json({ approvals: sessionRuntime.listPendingApprovals() }));

approvalRoutes.post('/:id/resolve', async (c) => {
  const body = await c.req.json<Partial<ResolveApprovalRequest>>().catch(() => null);
  if (!body || (body.decision !== 'approve' && body.decision !== 'reject')) {
    return c.json({ error: 'decision 必须为 approve 或 reject' }, 400);
  }
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 500)) {
    return c.json({ error: 'note 必须为不超过 500 字符的字符串' }, 400);
  }
  try {
    const result = await sessionRuntime.resolveApproval(c.req.param('id'), body.decision, body.note);
    return c.json(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '审批处理失败';
    const status = msg.includes('不存在') ? 404 : 409;
    return c.json({ error: msg }, status);
  }
});
