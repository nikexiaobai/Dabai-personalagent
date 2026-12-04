import type {
  AgentEvent,
  GlobalEvent,
  SendPromptRequest,
  UpsertAgentRequest,
  UpsertMemoryRequest,
} from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { deleteMemory, ensureMemoryStore, readMemory, upsertMemory } from './memory/store.ts';
import { sessionRuntime } from './session/runtime.ts';
import { startAgentScheduler } from './session/scheduler.ts';
import { tools } from './skills/registry.ts';
import { sessionStore } from './storage/sessionStore.ts';
import { getLLMConfig, getOwnerToken, getSandboxVaultConfig } from './vault/secrets.ts';

const app = new Hono();

app.use('/api/*', cors({ origin: '*' }));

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
    agents: sessionRuntime.listAgents().length,
    memories: sessionStore.listMemoryMeta().length,
    tools: tools.map((t) => ({
      name: t.name,
      riskTier: t.riskTier,
      description: t.description,
      parameters: t.parameters,
    })),
  });
});

// ==================== 专项角色（Agents）与主动提醒 ====================

app.get('/api/agents', (c) => c.json({ agents: sessionRuntime.listAgents() }));

app.post('/api/agents', async (c) => {
  const body = await c.req.json<Partial<UpsertAgentRequest>>().catch(() => null);
  if (!body?.name?.trim() || !body?.systemPrompt?.trim()) {
    return c.json({ error: '角色名称和角色指令不能为空' }, 400);
  }
  const agent = sessionRuntime.createAgent({
    name: body.name,
    tagline: body.tagline,
    avatar: body.avatar,
    systemPrompt: body.systemPrompt,
    allowedTools: body.allowedTools,
    schedule: body.schedule ?? null,
  });
  return c.json({ agent }, 201);
});

app.put('/api/agents/:id', async (c) => {
  const body = await c.req.json<Partial<UpsertAgentRequest>>().catch(() => null);
  if (!body) return c.json({ error: '请求格式错误' }, 400);
  const agent = sessionRuntime.updateAgent(c.req.param('id'), body);
  return agent ? c.json({ agent }) : c.json({ error: '角色不存在' }, 404);
});

app.delete('/api/agents/:id', (c) => {
  const deleted = sessionRuntime.deleteAgent(c.req.param('id'));
  return deleted ? c.json({ deleted: true }) : c.json({ error: '无法删除内置大白或角色不存在' }, 400);
});

app.post('/api/agents/:id/trigger', (c) => {
  try {
    const res = sessionRuntime.triggerAgent(c.req.param('id'), 'manual');
    return c.json(res, 202);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '触发失败' }, 409);
  }
});

app.post('/api/agents/:id/read', (c) => {
  sessionRuntime.markAgentRead(c.req.param('id'));
  return c.json({ ok: true });
});

app.get('/api/events', (c) => {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let chain = Promise.resolve();
    const send = (event: string, data: unknown) => {
      if (closed) return;
      chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {
        closed = true;
      });
    };

    const unsub = sessionRuntime.subscribeGlobal((ev: GlobalEvent) => send(ev.type, ev));
    const timer = setInterval(() => send('ping', {}), 25_000);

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

// ==================== 记忆与会话 ====================

app.get('/api/memories', (c) => {
  ensureMemoryStore();
  return c.json({ memories: sessionStore.listMemoryMeta() });
});

app.get('/api/memories/detail', (c) => {
  const uri = c.req.query('uri')?.trim();
  if (!uri) return c.json({ error: '缺少 uri 参数' }, 400);
  try {
    const { meta, content } = readMemory(uri, { trackHit: false });
    if (!meta) return c.json({ error: '记忆不存在' }, 404);
    return c.json({ meta, content });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '读取记忆失败' }, 404);
  }
});

app.put('/api/memories', async (c) => {
  const body = await c.req.json<Partial<UpsertMemoryRequest>>().catch(() => null);
  if (!body?.uri?.trim() || !body.scene || !body.tier || !body.summary?.trim() || typeof body.body !== 'string') {
    return c.json({ error: 'uri、scene、tier、summary、body 不能为空' }, 400);
  }
  try {
    const memory = upsertMemory({
      uri: body.uri.trim(),
      scene: body.scene,
      tier: body.tier,
      summary: body.summary.trim(),
      body: body.body,
      expectedVersion: body.expectedVersion,
      expiresAt: body.expiresAt ?? null,
    });
    return c.json({ memory });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '保存记忆失败';
    return c.json({ error: msg }, msg.includes('CAS') ? 409 : 400);
  }
});

app.delete('/api/memories', (c) => {
  const uri = c.req.query('uri')?.trim();
  if (!uri) return c.json({ error: '缺少 uri 参数' }, 400);
  try {
    return c.json({ deleted: deleteMemory(uri) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '删除记忆失败' }, 400);
  }
});

app.get('/api/sessions', (c) => {
  const agentId = c.req.query('agentId');
  return c.json({ sessions: sessionRuntime.list(agentId || undefined) });
});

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

startAgentScheduler();

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || 8787);

serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[dabai-brain] listening on http://${info.address}:${info.port}`);
});
