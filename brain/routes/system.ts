import {
  VALID_NOTIFICATION_CHANNELS,
  type NotificationChannelId,
  type UpdateModelSettingsRequest,
  type UpsertMcpServerRequest,
} from '@dabai/shared';
import { Hono } from 'hono';
import { dispatchNotifications, listNotificationChannels } from '../channels/dispatcher.ts';
import { wechatBridge } from '../channels/wechat/bridge.ts';
import { testLLMConnection } from '../llm/client.ts';
import { ensureMemoryStore, listMemories } from '../memory/store.ts';
import { isOwnerAuthenticated } from '../middleware/auth.ts';
import { sessionRuntime } from '../session/runtime.ts';
import { mcpManager } from '../tools/mcp/manager.ts';
import { tools } from '../tools/registry.ts';
import {
  getLLMConfig,
  getModelSettingsView,
  getOwnerToken,
  getSandboxVaultConfig,
  resetModelSettings,
  resolveTestLLMConfig,
  saveModelSettings,
} from '../vault/secrets.ts';

export const systemRoutes = new Hono();

systemRoutes.get('/health', (c) => {
  const authRequired = Boolean(getOwnerToken());
  if (authRequired && !isOwnerAuthenticated(c)) {
    return c.json({
      ok: true,
      service: 'dabai-brain',
      runtime: 'pi-durable',
      authRequired: true,
      mode: 'mock',
      model: 'protected',
      toolModel: 'protected',
      sandbox: 'off',
      agents: 0,
      memories: 0,
      tasks: 0,
      tools: [],
    });
  }

  ensureMemoryStore();
  const llm = getLLMConfig();
  const sandbox = getSandboxVaultConfig();
  const hasRealLLM = Boolean(llm.apiKey || llm.allowKeylessLocal);
  return c.json({
    ok: true,
    service: 'dabai-brain',
    runtime: 'pi-durable',
    authRequired,
    mode: hasRealLLM ? 'llm' : 'mock',
    model: hasRealLLM ? llm.model : 'local-mock',
    toolModel: hasRealLLM ? llm.toolModel : 'local-mock',
    sandbox: sandbox.provider,
    agents: sessionRuntime.listAgents().length,
    memories: listMemories().length,
    tasks: sessionRuntime.listTasks().filter((t) => t.status !== 'done').length,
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
    screenLease: sessionRuntime.getScreenLease(),
    wechat: wechatBridge.getStatus(),
  });
});

systemRoutes.get('/screen-lease', (c) => c.json({ lease: sessionRuntime.getScreenLease() }));

systemRoutes.post('/screen-lease/preempt', async (c) => {
  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as { reason?: string }));
  return c.json({ lease: sessionRuntime.preemptScreenLease(body?.reason) });
});

systemRoutes.post('/screen-lease/resume', async (c) => {
  const body = await c.req.json<{ sessionId?: string }>().catch(() => ({} as { sessionId?: string }));
  try {
    return c.json(sessionRuntime.resumeScreenLease(body?.sessionId));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '恢复屏幕租约失败' }, 409);
  }
});

systemRoutes.get('/mcp/servers', (c) =>
  c.json({
    servers: mcpManager.listServers(),
    configs: mcpManager.listServerConfigsMasked(),
  }),
);

systemRoutes.post('/mcp/servers', async (c) => {
  const body = await c.req.json<UpsertMcpServerRequest>().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: '请提供有效的 MCP 服务配置' }, 400);
  }
  try {
    const config = mcpManager.upsertServerConfig(body);
    const servers = await mcpManager.reload();
    return c.json({
      config,
      configs: mcpManager.listServerConfigsMasked(),
      servers,
      serverStatus: servers.find((s) => s.id === config.id) ?? null,
      toolCount: tools.length,
    });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '保存 MCP 服务失败' }, 400);
  }
});

systemRoutes.patch('/mcp/servers/:id/toggle', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ enabled?: boolean }>().catch(() => ({} as { enabled?: boolean }));
  if (typeof body?.enabled !== 'boolean') {
    return c.json({ error: '请明确指定 enabled 布尔值' }, 400);
  }
  try {
    const config = mcpManager.toggleServerConfig(id, body.enabled);
    const servers = await mcpManager.reload();
    return c.json({
      config,
      configs: mcpManager.listServerConfigsMasked(),
      servers,
      toolCount: tools.length,
    });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '切换 MCP 状态失败' }, 400);
  }
});

systemRoutes.delete('/mcp/servers/:id', async (c) => {
  const id = c.req.param('id');
  const removed = mcpManager.deleteServerConfig(id);
  if (!removed) {
    return c.json({ error: `未找到 MCP 服务：${id}` }, 404);
  }
  const servers = await mcpManager.reload();
  return c.json({
    removed: true,
    configs: mcpManager.listServerConfigsMasked(),
    servers,
    toolCount: tools.length,
  });
});

systemRoutes.post('/mcp/reload', async (c) => {
  const servers = await mcpManager.reload();
  return c.json({ servers, configs: mcpManager.listServerConfigsMasked(), toolCount: tools.length });
});

systemRoutes.get('/channels', (c) => c.json({ channels: listNotificationChannels() }));

systemRoutes.get('/settings/model', (c) => c.json({ settings: getModelSettingsView() }));

systemRoutes.put('/settings/model', async (c) => {
  const body = await c.req.json<UpdateModelSettingsRequest>().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: '请提供有效的模型设置参数' }, 400);
  }
  try {
    const settings = saveModelSettings(body);
    return c.json({ settings });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '保存模型设置失败' }, 400);
  }
});

systemRoutes.delete('/settings/model', (c) => {
  const settings = resetModelSettings();
  return c.json({ settings });
});

systemRoutes.post('/settings/model/test', async (c) => {
  const body = await c.req.json<UpdateModelSettingsRequest>().catch(() => ({} as UpdateModelSettingsRequest));
  let target: ReturnType<typeof resolveTestLLMConfig>;
  try {
    target = resolveTestLLMConfig(body);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '配置参数无效' }, 400);
  }

  const { status, result } = await testLLMConnection(target);
  return c.json({ result }, status);
});

systemRoutes.post('/channels/:id/test', async (c) => {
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
