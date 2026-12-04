import {
  isValidMemoryScope,
  VALID_MEMORY_SCENES,
  VALID_MEMORY_TIERS,
  VALID_NOTIFICATION_CHANNELS,
  VALID_PROMPT_MODES,
  VALID_SCHEDULE_REPEATS,
  type AgentEvent,
  type AgentSchedule,
  type GlobalEvent,
  type MemoryScope,
  type NotificationChannelId,
  type ResolveApprovalRequest,
  type SendPromptRequest,
  type UpsertAgentRequest,
  type UpsertMemoryRequest,
} from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { dispatchNotifications, listNotificationChannels } from './channels/dispatcher.ts';
import {
  deleteMemory,
  ensureMemoryStore,
  governMemories,
  readMemory,
  searchMemory,
  upsertMemory,
} from './memory/store.ts';
import { sessionRuntime } from './session/runtime.ts';
import { startAgentScheduler } from './session/scheduler.ts';
import { mcpManager } from './skills/mcp/manager.ts';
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

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function validateSchedule(schedule: unknown): string | null {
  if (schedule === null || schedule === undefined) return null;
  if (typeof schedule !== 'object' || Array.isArray(schedule)) return 'schedule 格式错误';
  const s = schedule as Partial<AgentSchedule>;
  if (typeof s.enabled !== 'boolean') return 'schedule.enabled 必须为布尔值';
  if (!s.repeat || !VALID_SCHEDULE_REPEATS.includes(s.repeat)) {
    return `schedule.repeat 仅支持 ${VALID_SCHEDULE_REPEATS.join(' / ')}`;
  }
  if (s.repeat === 'interval') {
    const mins = Number(s.intervalMinutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
      return 'schedule.intervalMinutes 需在 1 ~ 1440 分钟之间';
    }
  } else if (typeof s.time !== 'string' || !HHMM_RE.test(s.time.trim())) {
    return 'schedule.time 格式必须为 HH:mm（如 09:00）';
  }
  if (typeof s.prompt !== 'string' || s.prompt.length > 4000) {
    return 'schedule.prompt 格式错误或超出长度限制';
  }
  return null;
}

function validateAgentPayload(body: Partial<UpsertAgentRequest>, isCreate: boolean): string | null {
  if (isCreate && (!body.name?.trim() || !body.systemPrompt?.trim())) {
    return '角色名称和角色指令不能为空';
  }
  if (body.name !== undefined && (typeof body.name !== 'string' || body.name.trim().length > 60)) {
    return '角色名称不能超过 60 个字符';
  }
  if (body.tagline !== undefined && (typeof body.tagline !== 'string' || body.tagline.length > 160)) {
    return '一句话定位不能超过 160 个字符';
  }
  if (body.avatar !== undefined && (typeof body.avatar !== 'string' || body.avatar.length > 120_000)) {
    return '头像内容过大或格式无效';
  }
  if (body.systemPrompt !== undefined && (typeof body.systemPrompt !== 'string' || body.systemPrompt.length > 12_000)) {
    return '角色指令不能超过 12000 个字符';
  }
  if (
    body.allowedTools !== undefined &&
    (!Array.isArray(body.allowedTools) || !body.allowedTools.every((t) => typeof t === 'string'))
  ) {
    return 'allowedTools 必须为字符串数组';
  }
  if (
    body.notifyChannels !== undefined &&
    (!Array.isArray(body.notifyChannels) ||
      !body.notifyChannels.every((ch) => VALID_NOTIFICATION_CHANNELS.includes(ch as NotificationChannelId)))
  ) {
    return `notifyChannels 仅支持 ${VALID_NOTIFICATION_CHANNELS.join(' / ')}`;
  }
  return validateSchedule(body.schedule);
}

app.get('/api/health', (c) => {
  ensureMemoryStore();
  const llm = getLLMConfig();
  const sandbox = getSandboxVaultConfig();
  return c.json({
    ok: true,
    service: 'dabai-brain',
    runtime: 'pi-durable',
    authRequired: Boolean(getOwnerToken()),
    mode: llm.apiKey ? 'llm' : 'mock',
    model: llm.apiKey ? llm.model : 'local-mock',
    toolModel: llm.apiKey ? llm.toolModel : 'local-mock',
    sandbox: sandbox.provider,
    agents: sessionRuntime.listAgents().length,
    memories: sessionStore.listMemoryMeta().length,
    tools: tools.map((t) => ({
      name: t.name,
      title: t.title,
      category: t.category,
      riskTier: t.riskTier,
      description: t.description,
      parameters: t.parameters,
    })),
    channels: listNotificationChannels(),
    mcpServers: mcpManager.listServers(),
  });
});

// ==================== 外部 MCP 扩展服务 ====================

app.get('/api/mcp/servers', (c) => c.json({ servers: mcpManager.listServers() }));

app.post('/api/mcp/reload', async (c) => {
  const servers = await mcpManager.reload();
  return c.json({ servers, toolCount: tools.length });
});

// ==================== 外推通知通道（Channels） ====================

app.get('/api/channels', (c) => c.json({ channels: listNotificationChannels() }));

app.post('/api/channels/:id/test', async (c) => {
  const id = c.req.param('id') as NotificationChannelId;
  if (!VALID_NOTIFICATION_CHANNELS.includes(id)) {
    return c.json({ error: `不支持的通知通道：${id}` }, 400);
  }
  const [result] = await dispatchNotifications([id], {
    title: 'Dabai 外推通知通道测试',
    body: '通道连通成功！后续专项助手的定时提醒与 L3 高危审批通知会同步推送到这里。',
    eventType: 'test',
  });
  if (!result.ok) {
    const status = result.error?.includes('未配置') ? 400 : 502;
    return c.json({ error: result.error || '测试发送失败', result }, status);
  }
  return c.json({ result });
});

// ==================== 专项角色（Agents）与主动提醒 ====================

app.get('/api/agents', (c) => c.json({ agents: sessionRuntime.listAgents() }));

app.post('/api/agents', async (c) => {
  const body = await c.req.json<Partial<UpsertAgentRequest>>().catch(() => null);
  if (!body) return c.json({ error: '请求格式错误' }, 400);
  const validationErr = validateAgentPayload(body, true);
  if (validationErr) return c.json({ error: validationErr }, 400);
  const agent = sessionRuntime.createAgent({
    name: body.name!,
    tagline: body.tagline,
    avatar: body.avatar,
    systemPrompt: body.systemPrompt!,
    allowedTools: body.allowedTools,
    notifyChannels: body.notifyChannels,
    schedule: body.schedule ?? null,
  });
  return c.json({ agent }, 201);
});

app.put('/api/agents/:id', async (c) => {
  const body = await c.req.json<Partial<UpsertAgentRequest>>().catch(() => null);
  if (!body) return c.json({ error: '请求格式错误' }, 400);
  const validationErr = validateAgentPayload(body, false);
  if (validationErr) return c.json({ error: validationErr }, 400);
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

// ==================== L3 高危参数摘要审批 ====================

app.get('/api/approvals', (c) => c.json({ approvals: sessionRuntime.listPendingApprovals() }));

app.post('/api/approvals/:id/resolve', async (c) => {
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

// ==================== 记忆与会话 ====================

app.get('/api/memories', (c) => {
  ensureMemoryStore();
  const scopeRaw = c.req.query('scope')?.trim();
  const query = c.req.query('q')?.trim();

  if (scopeRaw && !isValidMemoryScope(scopeRaw)) {
    return c.json({ error: '无效的 scope 参数（仅支持 global 或 agent:<id>）' }, 400);
  }
  const scopes = scopeRaw ? [scopeRaw as MemoryScope] : undefined;

  if (query) {
    return c.json({ memories: searchMemory(query, { scopes, limit: 30 }) });
  }
  return c.json({ memories: sessionStore.listMemoryMeta(scopes) });
});

app.post('/api/memories/govern', (c) => {
  const result = governMemories();
  return c.json({ result });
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
  if (body.scope !== undefined && !isValidMemoryScope(body.scope)) {
    return c.json({ error: 'scope 仅支持 global 或 agent:<id>' }, 400);
  }
  if (!VALID_MEMORY_SCENES.includes(body.scene)) {
    return c.json({ error: `scene 仅支持 ${VALID_MEMORY_SCENES.join(' / ')}` }, 400);
  }
  if (!VALID_MEMORY_TIERS.includes(body.tier)) {
    return c.json({ error: `tier 仅支持 ${VALID_MEMORY_TIERS.join(' / ')}` }, 400);
  }
  if (body.body.length > 200_000) {
    return c.json({ error: '记忆正文不能超过 200,000 字符' }, 400);
  }
  if (body.expectedVersion !== undefined && (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 0)) {
    return c.json({ error: 'expectedVersion 必须为非负整数' }, 400);
  }
  if (body.expiresAt && Number.isNaN(Date.parse(body.expiresAt))) {
    return c.json({ error: 'expiresAt 不是有效的时间格式' }, 400);
  }
  try {
    const memory = upsertMemory({
      uri: body.uri.trim(),
      scope: body.scope,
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

const stopScheduler = startAgentScheduler();
void mcpManager.loadAndConnect();

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || 8787);

const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[dabai-brain] listening on http://${info.address}:${info.port}`);
});

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[dabai-brain] 收到 ${signal}，正在优雅释放锁与资源...`);
  stopScheduler();
  server.close();
  await mcpManager.disconnectAll().catch(() => {});
  await sessionRuntime.shutdown().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
