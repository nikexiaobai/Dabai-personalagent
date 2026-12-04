import type { AgentEvent, SendPromptRequest } from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { ensureMemoryStore } from './memory/store.ts';
import { sessionRuntime } from './session/runtime.ts';
import { tools } from './skills/registry.ts';
import { sessionStore } from './storage/sessionStore.ts';
import { getLLMConfig, getOwnerToken, getSandboxVaultConfig } from './vault/secrets.ts';

const app = new Hono();

app.use('/api/*', cors({ origin: '*' }));

// 可选 Owner Token 鉴权（配置 OWNER_TOKEN 后，保护除 /api/health 外的所有接口）
app.use('/api/*', async (c, next) => {
  const token = getOwnerToken();
  if (!token || c.req.path === '/api/health') return next();
  const auth = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  const queryToken = c.req.query('token')?.trim();
  if (auth !== token && queryToken !== token) {
    return c.json({ error: '未授权访问：缺少或错误的 OWNER_TOKEN' }, 401);
  }
  return next();
});

app.get('/api/health', (c) => {
  ensureMemoryStore();
  const llm = getLLMConfig();
  const sandbox = getSandboxVaultConfig();
  return c.json({
    ok: true,
    service: 'dabai-brain',
    runtime: 'pi-durable',
    mode: llm.apiKey ? 'llm' : 'mock',
    model: llm.apiKey ? llm.model : 'local-mock',
    toolModel: llm.apiKey ? llm.toolModel : 'local-mock',
    sandbox: sandbox.provider,
    memories: sessionStore.listMemoryMeta().length,
    tools: tools.map((t) => ({ name: t.name, riskTier: t.riskTier })),
  });
});

app.get('/api/memories', (c) => {
  ensureMemoryStore();
  return c.json({ memories: sessionStore.listMemoryMeta() });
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
    return c.json(sessionRuntime.prompt(c.req.param('id'), body.content, body.mode, body.requestId), 202);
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

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || 8787);

serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[dabai-brain] listening on http://${info.address}:${info.port}`);
});
