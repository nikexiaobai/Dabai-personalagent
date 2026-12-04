import type { MiddlewareHandler } from 'hono';
import { getOwnerToken } from '../vault/secrets.ts';

export const ownerAuthMiddleware: MiddlewareHandler = async (c, next) => {
  const token = getOwnerToken();
  if (!token || c.req.path === '/api/health') return next();
  const auth = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  const queryToken = c.req.query('token')?.trim();
  if (auth !== token && queryToken !== token) {
    return c.json({ error: '未授权访问：缺少或错误的 OWNER_TOKEN' }, 401);
  }
  return next();
};
