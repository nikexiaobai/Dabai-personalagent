import {
  VALID_NOTIFICATION_CHANNELS,
  VALID_SCHEDULE_REPEATS,
  type AgentSchedule,
  type GlobalEvent,
  type NotificationChannelId,
  type UpsertAgentRequest,
} from '@dabai/shared';
import { Hono } from 'hono';
import { createSSEStreamResponse } from '../middleware/sse.ts';
import { sessionRuntime } from '../session/runtime.ts';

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
  if (s.enabled && !s.prompt.trim()) {
    return '启用定时触发时，定时指令（schedule.prompt）不能为空';
  }
  return null;
}

function validateAgentPayload(body: Partial<UpsertAgentRequest>, isCreate: boolean): string | null {
  if (isCreate && (!body.name?.trim() || !body.systemPrompt?.trim())) {
    return '角色名称和角色指令不能为空';
  }
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 60)) {
    return '角色名称不能为空且不能超过 60 个字符';
  }
  if (body.tagline !== undefined && (typeof body.tagline !== 'string' || body.tagline.length > 160)) {
    return '一句话定位不能超过 160 个字符';
  }
  if (body.avatar !== undefined && (typeof body.avatar !== 'string' || body.avatar.length > 120_000)) {
    return '头像内容过大或格式无效';
  }
  if (
    body.systemPrompt !== undefined &&
    (typeof body.systemPrompt !== 'string' || !body.systemPrompt.trim() || body.systemPrompt.length > 12_000)
  ) {
    return '角色指令不能为空且不能超过 12000 个字符';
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

export const agentRoutes = new Hono();

agentRoutes.get('/agents', (c) => c.json({ agents: sessionRuntime.listAgents() }));

agentRoutes.post('/agents', async (c) => {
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

agentRoutes.put('/agents/:id', async (c) => {
  const body = await c.req.json<Partial<UpsertAgentRequest>>().catch(() => null);
  if (!body) return c.json({ error: '请求格式错误' }, 400);
  const validationErr = validateAgentPayload(body, false);
  if (validationErr) return c.json({ error: validationErr }, 400);
  const agent = sessionRuntime.updateAgent(c.req.param('id'), body);
  return agent ? c.json({ agent }) : c.json({ error: '角色不存在' }, 404);
});

agentRoutes.delete('/agents/:id', (c) => {
  const deleted = sessionRuntime.deleteAgent(c.req.param('id'));
  return deleted ? c.json({ deleted: true }) : c.json({ error: '无法删除内置大白或角色不存在' }, 400);
});

agentRoutes.post('/agents/:id/trigger', (c) => {
  try {
    const res = sessionRuntime.triggerAgent(c.req.param('id'), 'manual');
    return c.json(res, 202);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '触发失败' }, 409);
  }
});

agentRoutes.post('/agents/:id/read', (c) => {
  sessionRuntime.markAgentRead(c.req.param('id'));
  return c.json({ ok: true });
});

agentRoutes.get('/events', (c) =>
  createSSEStreamResponse(
    c,
    (send) => sessionRuntime.subscribeGlobal((ev: GlobalEvent) => send(ev.type, ev)),
    25_000,
  ),
);
