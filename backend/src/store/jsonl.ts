import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDataDirectory, hasDataFile, isMissing, readDataFile } from '../config/data-path.js';
import type { AppConfig } from '../config/env.js';
import type { ChatMessage, SessionMeta, SessionSummary } from '../types/index.js';

const DEFAULT_TITLE = '新对话';

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,249}$/.test(value);
}

async function sessionFile(config: AppConfig, id: string): Promise<string> {
  if (!isSessionId(id)) throw new Error('无效的会话 ID');
  await ensureDataDirectory(config.dataDir);
  await ensureDataDirectory(config.sessionsDir);
  return path.join(config.sessionsDir, id + '.jsonl');
}

function summarize(meta: SessionMeta, messages: ChatMessage[]): SessionSummary {
  let title = meta.title;
  if (title === DEFAULT_TITLE) {
    const first = messages.find((msg) => msg.role === 'user');
    const text = first?.content.replace(/^\/\w+\s*/, '').replace(/\s+/g, ' ').trim();
    if (text) title = text.length > 22 ? text.slice(0, 22) + '...' : text;
  }
  return {
    id: meta.id,
    title,
    createdAt: meta.createdAt,
    updatedAt: messages.at(-1)?.createdAt ?? meta.createdAt,
    messageCount: messages.length,
  };
}

export async function createSession(config: AppConfig, title?: string): Promise<SessionSummary> {
  const meta: SessionMeta = {
    type: 'meta',
    id: randomUUID(),
    title: title?.trim() || DEFAULT_TITLE,
    createdAt: new Date().toISOString(),
  };
  const file = await sessionFile(config, meta.id);
  await writeFile(file, JSON.stringify(meta) + '\n', { flag: 'wx', mode: 0o600 });
  return summarize(meta, []);
}

function validMessage(msg: ChatMessage): boolean {
  return typeof msg?.id === 'string'
    && ['user', 'assistant', 'tool', 'system'].includes(msg.role)
    && typeof msg.content === 'string'
    && typeof msg.createdAt === 'string' && Number.isFinite(Date.parse(msg.createdAt))
    && (msg.name === undefined || typeof msg.name === 'string')
    && (msg.toolCallId === undefined || typeof msg.toolCallId === 'string')
    && (msg.toolCalls === undefined || (Array.isArray(msg.toolCalls) && msg.toolCalls.every(
      (call) => typeof call?.id === 'string' && typeof call.name === 'string' && typeof call.arguments === 'string',
    )));
}

export async function getSession(config: AppConfig, id: string): Promise<{
  session: SessionSummary;
  messages: ChatMessage[];
} | null> {
  const raw = await readDataFile(await sessionFile(config, id));
  if (raw === null) return null;
  const [header, ...lines] = raw.split(/\r?\n/).filter((line) => line.trim());
  const meta: SessionMeta = JSON.parse(header ?? 'null');
  if (meta?.type !== 'meta' || meta.id !== id || typeof meta.title !== 'string'
    || typeof meta.createdAt !== 'string' || !Number.isFinite(Date.parse(meta.createdAt))) {
    throw new Error('会话元数据损坏');
  }
  const messages: ChatMessage[] = lines.map((line) => JSON.parse(line));
  if (!messages.every(validMessage)) throw new Error('会话消息损坏');
  return { session: summarize(meta, messages), messages };
}

export async function listSessions(config: AppConfig): Promise<SessionSummary[]> {
  await ensureDataDirectory(config.dataDir);
  await ensureDataDirectory(config.sessionsDir);
  const entries = await readdir(config.sessionsDir, { withFileTypes: true });
  const sessions: SessionSummary[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const id = entry.name.slice(0, -'.jsonl'.length);
    if (!isSessionId(id)) continue;
    // 删除中的会话或个别损坏的文件不应影响其他会话。
    const record = await getSession(config, id).catch(() => null);
    if (record) sessions.push(record.session);
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function appendMessages(config: AppConfig, id: string, messages: ChatMessage[]): Promise<void> {
  const file = await sessionFile(config, id);
  if (!(await hasDataFile(file))) throw new Error('会话不存在');
  if (!messages.length) return;
  // 不使用 O_CREAT，防止会话删除后晚到的回复重新创建空文件。
  const handle = await open(file, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    const { size } = await handle.stat();
    if (!size) throw new Error('缺少会话元数据');
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    const separator = last[0] === 10 ? '' : '\n';
    const lines = messages.map((msg) => JSON.stringify(msg)).join('\n');
    await handle.writeFile(separator + lines + '\n');
  } finally {
    await handle.close();
  }
}

export async function deleteSession(config: AppConfig, id: string): Promise<boolean> {
  const file = await sessionFile(config, id);
  if (!(await hasDataFile(file))) return false;
  try {
    await unlink(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
