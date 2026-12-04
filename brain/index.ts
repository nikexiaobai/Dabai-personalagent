import type {
  AgentEvent,
  CreateSessionRequest,
  SendPromptRequest,
  StreamChatRequest,
} from '@dabai/shared';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { streamLLMCompletion } from './session/llmStream.ts';
import { sessionRuntime } from './session/sessionRuntime.ts';
import { skillRegistry } from './skills/registry.ts';

const app = new Hono();

app.use(
  '/api/*',
  cors({
    origin: ['http://127.0.0.1:5173', 'http://localhost:5173'],
  }),
);

app.get('/api/health', (c) => {
  const hasKey = Boolean(process.env.LLM_API_KEY?.trim());
  return c.json({
    ok: true,
    service: 'dabai-brain',
    runtime: 'pi-durable',
    mode: hasKey ? 'llm' : 'mock',
    model: hasKey ? process.env.LLM_MODEL || 'deepseek-v4.1-flash' : 'local-mock',
    tools: skillRegistry.list().map((t) => ({ name: t.name, riskTier: t.riskTier })),
  });
});

// ==================== Pi Durable 会话与事件流接口 ====================

app.get('/api/sessions', (c) => {
  return c.json({ sessions: sessionRuntime.listSessions() });
});

app.post('/api/sessions', async (c) => {
  const body = await c.req.json<CreateSessionRequest>().catch(() => ({} as CreateSessionRequest));
  const session = sessionRuntime.createSession(body.title);
  return c.json({ session }, 201);
});

app.get('/api/sessions/:id', (c) => {
  const detail = sessionRuntime.getSessionDetail(c.req.param('id'));
  if (!detail) {
    return c.json({ error: '会话不存在' }, 404);
  }
  return c.json({ session: detail });
});

app.delete('/api/sessions/:id', (c) => {
  const deleted = sessionRuntime.deleteSession(c.req.param('id'));
  return c.json({ deleted });
});

/**
 * Pi 统一输入接口：空闲态启动 Agent Loop；运行中自动走 Steer（立刻纠偏）或 Follow-up（排队跟进）
 */
app.post('/api/sessions/:id/prompt', async (c) => {
  const sessionId = c.req.param('id');
  const body = await c.req.json<Partial<SendPromptRequest>>().catch(() => null);
  const content = body?.content?.trim();

  if (!content) {
    return c.json({ error: 'content 不能为空' }, 400);
  }

  try {
    const res = sessionRuntime.sendPrompt(sessionId, content, body?.mode);
    return c.json(res, 202);
  } catch (err) {
    const message = err instanceof Error ? err.message : '提交指令失败';
    return c.json({ error: message }, 409);
  }
});

app.post('/api/sessions/:id/abort', (c) => {
  const aborted = sessionRuntime.abort(c.req.param('id'));
  return c.json({ aborted });
});

/**
 * 持久化 SSE 事件订阅流（断连不影响后台 Agent Loop 推进，重连自动同步 SQLite 快照）
 */
app.get('/api/sessions/:id/events', (c) => {
  const sessionId = c.req.param('id');
  const existing = sessionRuntime.getSessionDetail(sessionId);
  if (!existing) {
    return c.json({ error: '会话不存在' }, 404);
  }

  return streamSSE(c, async (stream) => {
    let closed = false;
    let writeChain = Promise.resolve();

    const enqueueWrite = (event: AgentEvent) => {
      if (closed) return;
      writeChain = writeChain
        .then(() =>
          stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          }),
        )
        .catch(() => {
          closed = true;
        });
    };

    const unsubscribe = sessionRuntime.subscribe(sessionId, enqueueWrite);

    const heartbeat = setInterval(() => {
      if (closed) return;
      writeChain = writeChain
        .then(() => stream.writeSSE({ event: 'ping', data: '{}' }))
        .catch(() => {
          closed = true;
        });
    }, 20_000);

    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        resolve();
      });
    });
  });
});

// ==================== 保留简易单轮流式接口兼容 ====================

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
      const result = await streamLLMCompletion({
        messages,
        tools: [],
        sessionId,
        signal: abortController.signal,
        onDelta: async (text) => {
          await stream.writeSSE({
            event: 'delta',
            data: JSON.stringify({ text }),
          });
        },
      });
      await stream.writeSSE({
        event: 'done',
        data: JSON.stringify({ finishReason: result.finishReason, mode: result.mode }),
      });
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
    const mode = process.env.LLM_API_KEY?.trim()
      ? `LLM (${process.env.LLM_MODEL || 'deepseek-v4.1-flash'})`
      : 'Local Mock Stream';
    console.log(
      `[dabai-brain] Pi Durable listening on http://${info.address}:${info.port} · mode: ${mode}`,
    );
  },
);
