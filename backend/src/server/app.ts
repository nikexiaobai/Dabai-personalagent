import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { runAgentLoop } from '../agent/loop.js';
import type { AppConfig } from '../config/env.js';
import { LlmClient } from '../llm/client.js';
import { MemoryLoader } from '../memory/loader.js';
import { JsonlSessionStore } from '../store/jsonl.js';
import { ConfirmGate } from '../tools/confirm.js';
import { ToolRegistry } from '../tools/index.js';
import type { SseEvent } from '../types/index.js';

export function createApp(config: AppConfig): Hono {
  const app = new Hono();
  const store = new JsonlSessionStore(config.sessionsDir);
  const memory = new MemoryLoader(
    config.memoryFile,
    config.skillsDir,
    config.repoRoot,
  );
  const confirmGate = new ConfirmGate();
  const tools = new ToolRegistry(config, confirmGate);
  const llm = new LlmClient(config);

  app.use('/api/*', cors());

  app.get('/health', (c) =>
    c.json({
      ok: true,
      model: config.llmModel,
      modelConfigured: config.llmApiKey.length > 0,
      workspaceDir: config.workspaceDir,
    }),
  );

  app.get('/api/sessions', async (c) => {
    const sessions = await store.listSessions();
    return c.json({ sessions });
  });

  app.post('/api/sessions', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { title?: string };
    const session = await store.createSession(body.title);
    return c.json({ session }, 201);
  });

  app.get('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    try {
      const loaded = await store.loadSession(id);
      if (!loaded) return c.json({ error: 'Session not found' }, 404);
      return c.json({ session: loaded.summary, messages: loaded.messages });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Invalid session id' },
        400,
      );
    }
  });

  app.delete('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    try {
      const deleted = await store.deleteSession(id);
      if (!deleted) return c.json({ error: 'Session not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Invalid session id' },
        400,
      );
    }
  });

  app.get('/api/memory', async (c) => {
    const [content, skills] = await Promise.all([
      memory.readMemory(),
      memory.listSkills(),
    ]);
    return c.json({ content, skills });
  });

  app.put('/api/memory', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      content?: unknown;
    } | null;
    if (!body || typeof body.content !== 'string') {
      return c.json({ error: 'content must be a string' }, 400);
    }
    await memory.writeMemory(body.content);
    return c.json({ ok: true });
  });

  app.post('/api/confirm', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      id?: unknown;
      approved?: unknown;
    } | null;
    if (
      !body ||
      typeof body.id !== 'string' ||
      typeof body.approved !== 'boolean'
    ) {
      return c.json({ error: 'Invalid confirm payload' }, 400);
    }
    const resolved = confirmGate.resolve(body.id, body.approved);
    if (!resolved) {
      return c.json({ error: 'Confirm request not found or expired' }, 404);
    }
    return c.json({ ok: true });
  });

  app.post('/api/chat', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      sessionId?: unknown;
      message?: unknown;
    } | null;
    const sessionId =
      typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';

    if (!sessionId || !message) {
      return c.json({ error: 'sessionId and message are required' }, 400);
    }

    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());

      const emit = async (event: SseEvent): Promise<void> => {
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event.data),
        });
      };

      try {
        await runAgentLoop({
          sessionId,
          userText: message,
          config,
          store,
          memory,
          llm,
          tools,
          onEvent: emit,
          signal: controller.signal,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await emit({ type: 'error', data: { message: msg } });
      }
    });
  });

  return app;
}
