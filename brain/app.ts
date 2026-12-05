import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { ownerAuthMiddleware } from './middleware/auth.ts';
import { agentRoutes } from './routes/agents.ts';
import { approvalRoutes } from './routes/approvals.ts';
import { memoryRoutes } from './routes/memories.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { systemRoutes } from './routes/system.ts';
import { taskRoutes } from './routes/tasks.ts';
import { wechatRoutes } from './routes/wechat.ts';

export function createApp(): Hono {
  const app = new Hono();

  app.use('/api/*', cors({ origin: '*' }));
  app.use('/api/*', ownerAuthMiddleware);

  app.route('/api', systemRoutes);
  app.route('/api', agentRoutes);
  app.route('/api/approvals', approvalRoutes);
  app.route('/api/memories', memoryRoutes);
  app.route('/api/sessions', sessionRoutes);
  app.route('/api/tasks', taskRoutes);
  app.route('/api/wechat', wechatRoutes);

  return app;
}
