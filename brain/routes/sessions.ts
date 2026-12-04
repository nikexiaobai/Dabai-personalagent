import { VALID_PROMPT_MODES, type AgentEvent, type SendPromptRequest } from '@dabai/shared';
import { Hono } from 'hono';
import { createSSEStreamResponse } from '../middleware/sse.ts';
import { sessionRuntime } from '../session/runtime.ts';

export const sessionRoutes = new Hono();

sessionRoutes.get('/', (c) => {
  const agentId = c.req.query('agentId');
  return c.json({ sessions: sessionRuntime.list(agentId || undefined) });
});

sessionRoutes.post('/', async (c) => {
  const body = await c.req.json<{ title?: string }>().catch(() => ({} as { title?: string }));
  return c.json({ session: sessionRuntime.create(body.title) }, 201);
});

sessionRoutes.get('/:id', (c) => {
  const session = sessionRuntime.getDetail(c.req.param('id'));
  return session ? c.json({ session }) : c.json({ error: '会话不存在' }, 404);
});

sessionRoutes.delete('/:id', (c) => c.json({ deleted: sessionRuntime.remove(c.req.param('id')) }));

sessionRoutes.post('/:id/prompt', async (c) => {
  const body = await c.req.json<Partial<SendPromptRequest>>().catch(() => null);
  if (!body?.content?.trim()) return c.json({ error: 'content 不能为空' }, 400);
  if (body.content.length > 50_000) return c.json({ error: '单条消息不能超过 50,000 字符' }, 400);
  if (body.mode !== undefined && !VALID_PROMPT_MODES.includes(body.mode)) {
    return c.json({ error: `mode 仅支持 ${VALID_PROMPT_MODES.join(' / ')}` }, 400);
  }
  try {
    return c.json(sessionRuntime.prompt(c.req.param('id'), body.content, body.mode, body.requestId), 202);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '提交失败' }, 409);
  }
});

sessionRoutes.post('/:id/abort', (c) => c.json({ aborted: sessionRuntime.abort(c.req.param('id')) }));

sessionRoutes.get('/:id/events', (c) => {
  const id = c.req.param('id');
  if (!sessionRuntime.getDetail(id)) return c.json({ error: '会话不存在' }, 404);

  return createSSEStreamResponse(
    c,
    (send) => sessionRuntime.subscribe(id, (ev: AgentEvent) => send(ev.type, ev)),
    20_000,
  );
});
