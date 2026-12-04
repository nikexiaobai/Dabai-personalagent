import { VALID_NOTIFICATION_CHANNELS, type NotificationChannelId } from '@dabai/shared';
import { Hono } from 'hono';
import { dispatchNotifications, listNotificationChannels } from '../channels/dispatcher.ts';
import { ensureMemoryStore } from '../memory/store.ts';
import { sessionRuntime } from '../session/runtime.ts';
import { mcpManager } from '../skills/mcp/manager.ts';
import { tools } from '../skills/registry.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { getLLMConfig, getOwnerToken, getSandboxVaultConfig } from '../vault/secrets.ts';

export const systemRoutes = new Hono();

systemRoutes.get('/health', (c) => {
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

systemRoutes.get('/mcp/servers', (c) => c.json({ servers: mcpManager.listServers() }));

systemRoutes.post('/mcp/reload', async (c) => {
  const servers = await mcpManager.reload();
  return c.json({ servers, toolCount: tools.length });
});

systemRoutes.get('/channels', (c) => c.json({ channels: listNotificationChannels() }));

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
