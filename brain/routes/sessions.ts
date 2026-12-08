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
  const content = typeof body?.content === 'string' ? body.content : '';
  const attachments = Array.isArray(body?.attachments) ? body.attachments : undefined;
  if (!content.trim() && (!attachments || attachments.length === 0)) {
    return c.json({ error: '消息内容和附件不能同时为空' }, 400);
  }
  if (content.length > 200_000) return c.json({ error: '单条消息不能超过 200,000 字符' }, 400);
  if (body?.mode !== undefined && !VALID_PROMPT_MODES.includes(body.mode)) {
    return c.json({ error: `mode 仅支持 ${VALID_PROMPT_MODES.join(' / ')}` }, 400);
  }
  try {
    const res = await sessionRuntime.prompt(
      c.req.param('id'),
      content,
      body?.mode,
      body?.requestId,
      attachments,
    );
    return c.json(res, 202);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '提交失败';
    if (msg.includes('会话不存在')) return c.json({ error: msg }, 404);
    const isValidation = /(暂不支持|超过|为空|解析失败|解码失败|最多附带)/.test(msg);
    return c.json({ error: msg }, isValidation ? 400 : 409);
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
