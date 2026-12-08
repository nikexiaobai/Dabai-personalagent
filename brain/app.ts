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
import { getOwnerToken } from './vault/secrets.ts';

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function getConfiguredCorsOrigins(): Set<string> {
  const raw = process.env.CORS_ALLOWED_ORIGINS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function isTrustedBrowserOrigin(origin: string): boolean {
  if (LOOPBACK_ORIGIN_RE.test(origin)) return true;
  if (getConfiguredCorsOrigins().has(origin)) return true;
  // 若用户显式配置了 OWNER_TOKEN，跨设备局域网网页端凭 Bearer Token 鉴权放行
  if (getOwnerToken()) return true;
  return false;
}

export function createApp(): Hono {
  const app = new Hono();

  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        return isTrustedBrowserOrigin(origin) ? origin : null;
      },
    }),
  );

  // 防御恶意网页 Drive-by CSRF / RCE：未配置 OWNER_TOKEN 时，拒绝非授信浏览器 Origin 跨站访问本地 API
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && c.req.method.toUpperCase() !== 'OPTIONS' && !isTrustedBrowserOrigin(origin)) {
      return c.json({ error: '安全策略拦截：拒绝未授权的跨站浏览器请求，请使用本机访问或配置 OWNER_TOKEN' }, 403);
    }
    return next();
  });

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
