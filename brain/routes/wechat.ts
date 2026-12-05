import { Hono } from 'hono';
import { wechatBridge } from '../channels/wechat/bridge.ts';

export const wechatRoutes = new Hono();

wechatRoutes.get('/status', (c) => c.json({ status: wechatBridge.getStatus() }));

wechatRoutes.post('/login/start', async (c) => {
  try {
    const status = await wechatBridge.startLogin();
    return c.json({ status });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '获取微信登录二维码失败' }, 502);
  }
});

wechatRoutes.post('/login/verify-code', async (c) => {
  const body = await c.req.json<{ code?: string }>().catch(() => ({} as { code?: string }));
  try {
    const status = wechatBridge.submitVerifyCode(body?.code ?? '');
    return c.json({ status });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '提交配对码失败' }, 400);
  }
});

wechatRoutes.post('/login/cancel', (c) => c.json({ status: wechatBridge.cancelLogin() }));

wechatRoutes.post('/reconnect', async (c) => {
  try {
    const status = await wechatBridge.startMonitor();
    return c.json({ status });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '重连微信失败' }, 400);
  }
});

wechatRoutes.post('/logout', async (c) => {
  const status = await wechatBridge.logout();
  return c.json({ status });
});

wechatRoutes.post('/test', async (c) => {
  const res = await wechatBridge.pushToOwner(
    'Dabai 个人微信 Bot 连通测试',
    '你好！个人微信双向链路已就绪。现在你可以直接在这里发文字、语音或图片遥控家里的大白，也能直接回复「批准 / 拒绝」处理高危审批。',
  );
  if (!res.ok) {
    return c.json({ error: res.error || '发送微信测试消息失败' }, 400);
  }
  return c.json({ ok: true, status: wechatBridge.getStatus() });
});
