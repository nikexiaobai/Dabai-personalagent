import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { wechatBridge } from './channels/wechat/bridge.ts';
import { sessionRuntime } from './session/runtime.ts';
import { startAgentScheduler } from './session/scheduler.ts';
import { mcpManager } from './skills/mcp/manager.ts';

const app = createApp();

const stopScheduler = startAgentScheduler();
void mcpManager.loadAndConnect();
void wechatBridge.autoStart();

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
  await wechatBridge.stop().catch(() => {});
  await mcpManager.disconnectAll().catch(() => {});
  await sessionRuntime.shutdown().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
