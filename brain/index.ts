import type { AgentEvent, SendPromptRequest } from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { sessionRuntime } from './session/runtime.ts';
import { tools } from './skills/registry.ts';

const app = new Hono();

app.use('/api/*', cors({ origin: ['http://127.0.0.1:5173', 'http://localhost:5173'] }));

app.get('/api/health', (c) => {
  const hasKey = Boolean(process.env.LLM_API_KEY?.trim());
  return c.json({
    ok: true,
    service: 'dabai-brain',
    runtime: 'pi-durable',
    mode: hasKey ? 'llm' : 'mock',
    model: hasKey ? process.env.LLM_MODEL || 'deepseek-v4.1-flash' : 'local-mock',
    tools: tools.map((t) => t.name),
  });
});

app.get('/api/sessions', (c) => c.json({ sessions: sessionRuntime.list() }));

app.post('/api/sessions', async (c) => {
  const body = await c.req.json<{ title?: string }>().catch(() => ({} as { title?: string }));
  return c.json({ session: sessionRuntime.create(body.title) }, 201);
});

app.get('/api/sessions/:id', (c) => {
  const session = sessionRuntime.getDetail(c.req.param('id'));
  return session ? c.json({ session }) : c.json({ error: '会话不存在' }, 404);
});

app.delete('/api/sessions/:id', (c) => c.json({ deleted: sessionRuntime.remove(c.req.param('id')) }));

app.post('/api/sessions/:id/prompt', async (c) => {
  const body = await c.req.json<Partial<SendPromptRequest>>().catch(() => null);
  if (!body?.content?.trim()) return c.json({ error: 'content 不能为空' }, 400);
  try {
    return c.json(sessionRuntime.prompt(c.req.param('id'), body.content, body.mode), 202);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '提交失败' }, 409);
  }
});

app.post('/api/sessions/:id/abort', (c) => c.json({ aborted: sessionRuntime.abort(c.req.param('id')) }));

app.get('/api/sessions/:id/events', (c) => {
  const id = c.req.param('id');
  if (!sessionRuntime.getDetail(id)) return c.json({ error: '会话不存在' }, 404);

  return streamSSE(c, async (stream) => {
    let closed = false;
    let chain = Promise.resolve();
    const send = (event: string, data: unknown) => {
      if (closed) return;
      chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {
        closed = true;
      });
    };

    const unsub = sessionRuntime.subscribe(id, (ev: AgentEvent) => send(ev.type, ev));
    const timer = setInterval(() => send('ping', {}), 20_000);

    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        closed = true;
        clearInterval(timer);
        unsub();
        resolve();
      });
    });
  });
});

serve({ fetch: app.fetch, port: Number(process.env.PORT || 8787), hostname: '127.0.0.1' }, (info) => {
  console.log(`[dabai-brain] listening on http://${info.address}:${info.port}`);
});
