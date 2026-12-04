import type { StreamChatRequest } from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { runStreamChat } from './session/streamChat.ts';

const app = new Hono();

app.use(
  '/api/*',
  cors({
    origin: ['http://127.0.0.1:5173', 'http://localhost:5173'],
  }),
);

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'dabai-brain',
    mode: process.env.LLM_API_KEY?.trim() ? 'llm' : 'mock',
    model: process.env.LLM_API_KEY?.trim()
      ? process.env.LLM_MODEL || 'deepseek-v4.1-flash'
      : 'local-mock',
  });
});

app.post('/api/chat/stream', async (c) => {
  const body = await c.req.json<Partial<StreamChatRequest>>().catch(() => null);
  const messages = body?.messages;
  const sessionId = body?.sessionId;

  if (!Array.isArray(messages) || messages.length === 0) {
    return c.json({ error: 'messages 不能为空' }, 400);
  }

  const abortController = new AbortController();

  return streamSSE(c, async (stream) => {
    stream.onAbort(() => {
      abortController.abort();
    });

    try {
      await runStreamChat(
        messages,
        sessionId,
        {
          onDelta: async (text) => {
            await stream.writeSSE({
              event: 'delta',
              data: JSON.stringify({ text }),
            });
          },
          onDone: async (meta) => {
            await stream.writeSSE({
              event: 'done',
              data: JSON.stringify(meta),
            });
          },
        },
        abortController.signal,
      );
    } catch (err) {
      if (abortController.signal.aborted) return;
      const message = err instanceof Error ? err.message : '流式生成失败';
      await stream.writeSSE({
        event: 'error',
        data: JSON.stringify({ message }),
      });
    }
  });
});

const port = Number(process.env.PORT || 8787);

serve(
  {
    fetch: app.fetch,
    port,
    hostname: '127.0.0.1',
  },
  (info) => {
    const mode = process.env.LLM_API_KEY?.trim() ? `LLM (${process.env.LLM_MODEL || 'deepseek-v4.1-flash'})` : 'Local Mock Stream';
    console.log(`[dabai-brain] listening on http://${info.address}:${info.port} · mode: ${mode}`);
  },
);
