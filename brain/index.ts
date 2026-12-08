import { serve } from '@hono/node-server';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { createApp } from './app.ts';
import { wechatBridge } from './channels/wechat/bridge.ts';
import { sessionRuntime } from './session/runtime.ts';
import { startAgentScheduler } from './session/scheduler.ts';
import { mcpManager } from './tools/mcp/manager.ts';

const proxyUrl =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy;
if (proxyUrl) {
  const existingNoProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  const mergedNoProxy = [...new Set([...existingNoProxy.split(','), 'localhost', '127.0.0.1', '::1'].map((s) => s.trim()).filter(Boolean))].join(',');
  setGlobalDispatcher(new EnvHttpProxyAgent({ noProxy: mergedNoProxy }));
  console.log(`[dabai-brain] 已自动启用系统环境代理 (${proxyUrl})`);
}

const app = createApp();

sessionRuntime.start();

// 组装根：把会话能力注入下层通道，避免 channels 反向 import session
wechatBridge.attachSession({
  create: (title) => sessionRuntime.create(title),
  subscribe: (id, fn) => sessionRuntime.subscribe(id, fn),
  abort: (id) => sessionRuntime.abort(id),
  listPendingApprovals: () => sessionRuntime.listPendingApprovals(),
  resolveApproval: (id, decision, note) => sessionRuntime.resolveApproval(id, decision, note),
  prompt: (id, content, attachments) => sessionRuntime.prompt(id, content, undefined, undefined, attachments),
  emitGlobalEvent: (ev) => sessionRuntime.emitGlobalEvent(ev),
});

const stopScheduler = startAgentScheduler();
void mcpManager.loadAndConnect();
void wechatBridge.autoStart();

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || 8787);

const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[dabai-brain] listening on http://${info.address}:${info.port}`);
  if ((host === '0.0.0.0' || host === '::') && !process.env.OWNER_TOKEN?.trim()) {
    console.log('[dabai-brain] 提示：当前监听局域网地址且未设置 OWNER_TOKEN；在公共 Wi-Fi 下建议于 brain/.env 配置 OWNER_TOKEN');
  }
});

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[dabai-brain] 收到 ${signal}，正在优雅释放锁与资源...`);
  setTimeout(() => process.exit(1), 10_000).unref();
  stopScheduler();
  server.close();
  await wechatBridge.stop().catch(() => {});
  await mcpManager.disconnectAll().catch(() => {});
  await sessionRuntime.shutdown().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
