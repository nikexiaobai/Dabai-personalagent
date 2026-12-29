import express, { Router, type Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { loadMemory, saveMemory } from '../memory/loader.js';
import {
  createSession, deleteSession, getSession, isSessionId, listSessions,
} from '../store/jsonl.js';
import { Confirmations } from '../tools/confirm.js';
import { streamChat } from './chat.js';

export function createApi(config: AppConfig) {
  const api = Router({ caseSensitive: true, strict: true });
  const confirmations = new Confirmations();
  const busy = new Set<string>();

  // 同一会话的生成和删除不能并行。在大小写不敏感的磁盘上也使用同一把锁。
  async function withSessionLock(id: string, res: Response, run: () => Promise<void>) {
    const key = id.toLowerCase();
    if (busy.has(key)) return res.status(409).send('会话正在处理中，请稍后再试');
    busy.add(key);
    try {
      await run();
    } finally {
      busy.delete(key);
    }
  }

  api.use(express.json({ limit: '1mb' }));
  api.use((req, res, next) => {
    if (req.method === 'POST' || req.method === 'PUT') {
      if (req.body === undefined && (req.headers['transfer-encoding'] || Number(req.headers['content-length']))) {
        return res.status(415).send('请使用 application/json 请求体');
      }
      if (Array.isArray(req.body)) return res.status(400).send('请求体必须为 JSON 对象');
    }
    next();
  });

  api.get('/sessions', async (_req, res) => {
    res.json({ sessions: await listSessions(config) });
  });

  api.post('/sessions', async (req, res) => {
    const title: unknown = req.body?.title;
    if (title !== undefined && (typeof title !== 'string' || title.length > 200)) {
      return res.status(400).send('会话标题必须是 200 字以内的字符串');
    }
    res.status(201).json({ session: await createSession(config, title) });
  });

  api.get('/sessions/:id', async (req, res) => {
    const { id } = req.params;
    if (!isSessionId(id)) return res.status(400).send('会话 ID 无效');
    const result = await getSession(config, id);
    if (!result) return res.status(404).send('会话不存在');
    res.json(result);
  });

  api.delete('/sessions/:id', async (req, res) => {
    const { id } = req.params;
    if (!isSessionId(id)) return res.status(400).send('会话 ID 无效');
    await withSessionLock(id, res, async () => {
      if (await deleteSession(config, id)) res.json({ ok: true });
      else res.status(404).send('会话不存在');
    });
  });

  api.get('/memory', async (_req, res) => {
    res.json(await loadMemory(config));
  });

  api.put('/memory', async (req, res) => {
    const content: unknown = req.body?.content;
    if (typeof content !== 'string') return res.status(400).send('记忆内容必须是字符串');
    await saveMemory(config, content);
    res.json({ ok: true });
  });

  api.post('/confirm', (req, res) => {
    const { id, approved } = req.body ?? {};
    if (typeof id !== 'string' || !id || typeof approved !== 'boolean') {
      return res.status(400).send('请提供确认 ID 和布尔值 approved');
    }
    if (!confirmations.respond(id, approved)) return res.status(404).send('确认请求不存在或已失效');
    res.json({ ok: true });
  });

  api.post('/chat', async (req, res) => {
    const { sessionId, message } = req.body ?? {};
    if (!isSessionId(sessionId) || typeof message !== 'string' || !message.trim()) {
      return res.status(400).send('请提供有效的会话 ID 和非空消息');
    }
    await withSessionLock(sessionId, res, async () => {
      const session = await getSession(config, sessionId);
      if (!session) {
        res.status(404).send('会话不存在');
        return;
      }
      await streamChat(res, config, confirmations, sessionId, message, session.messages);
    });
  });

  return api;
}
