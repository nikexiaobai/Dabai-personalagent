import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getOwnerToken } from '../vault/secrets.ts';

function constantTimeEquals(candidate: string | undefined, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * 判断当前请求是否已通过 OWNER_TOKEN 鉴权（未启用 OWNER_TOKEN 时视为本机免密放行）
 */
export function isOwnerAuthenticated(c: Context): boolean {
  const token = getOwnerToken();
  if (!token) return true;
  const auth = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (constantTimeEquals(auth, token)) return true;
  // SSE 订阅（EventSource）允许通过 ?token= 透传鉴权
  const queryToken = c.req.query('token')?.trim();
  return constantTimeEquals(queryToken, token);
}

export const ownerAuthMiddleware: MiddlewareHandler = async (c, next) => {
  if (c.req.path === '/api/health' || isOwnerAuthenticated(c)) {
    return next();
  }
  return c.json({ error: '未授权访问：缺少或错误的 OWNER_TOKEN' }, 401);
};
