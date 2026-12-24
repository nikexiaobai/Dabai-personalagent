import { randomUUID } from 'node:crypto';
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import type {
  ChatMessage,
  SessionMeta,
  SessionSummary,
} from '../types/index.js';

const SAFE_SESSION_ID = /^[a-zA-Z0-9_-]+$/;

function assertValidSessionId(sessionId: string): void {
  if (!SAFE_SESSION_ID.test(sessionId)) {
    throw new Error(`Invalid session id: ${sessionId}`);
  }
}

export class JsonlSessionStore {
  constructor(private readonly sessionsDir: string) {}

  private filePath(sessionId: string): string {
    assertValidSessionId(sessionId);
    return path.join(this.sessionsDir, `${sessionId}.jsonl`);
  }

  async ensureDir(): Promise<void> {
    await mkdir(this.sessionsDir, { recursive: true });
  }

  async listSessions(): Promise<SessionSummary[]> {
    await this.ensureDir();
    const files = await readdir(this.sessionsDir);
    const summaries: SessionSummary[] = [];

    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const id = file.slice(0, -'.jsonl'.length);
      if (!SAFE_SESSION_ID.test(id)) continue;

      const fullPath = path.join(this.sessionsDir, file);
      const [content, fileStat] = await Promise.all([
        readFile(fullPath, 'utf-8'),
        stat(fullPath),
      ]);
      const parsed = this.parseJsonl(id, content, fileStat.mtime.toISOString());
      summaries.push(parsed.summary);
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createSession(title?: string): Promise<SessionSummary> {
    await this.ensureDir();
    const id = `s_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      type: 'meta',
      id,
      title: title?.trim() || '新对话',
      createdAt: now,
    };
    await writeFile(this.filePath(id), `${JSON.stringify(meta)}\n`, 'utf-8');
    return {
      id,
      title: meta.title,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
    };
  }

  async loadSession(
    sessionId: string,
  ): Promise<{ summary: SessionSummary; messages: ChatMessage[] } | null> {
    await this.ensureDir();
    const fullPath = this.filePath(sessionId);
    try {
      const [content, fileStat] = await Promise.all([
        readFile(fullPath, 'utf-8'),
        stat(fullPath),
      ]);
      return this.parseJsonl(sessionId, content, fileStat.mtime.toISOString());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async appendMessages(
    sessionId: string,
    messages: ChatMessage[],
  ): Promise<void> {
    if (messages.length === 0) return;
    await this.ensureDir();
    const existing = await this.loadSession(sessionId);
    if (!existing) {
      const firstUser = messages.find((m) => m.role === 'user');
      const autoTitle = firstUser
        ? firstUser.content.trim().slice(0, 24) || '新对话'
        : '新对话';
      const meta: SessionMeta = {
        type: 'meta',
        id: sessionId,
        title: autoTitle,
        createdAt: new Date().toISOString(),
      };
      await writeFile(
        this.filePath(sessionId),
        `${JSON.stringify(meta)}\n`,
        'utf-8',
      );
    }
    const lines = `${messages.map((m) => JSON.stringify(m)).join('\n')}\n`;
    await appendFile(this.filePath(sessionId), lines, 'utf-8');
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    const fullPath = this.filePath(sessionId);
    try {
      await unlink(fullPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }

  private parseJsonl(
    sessionId: string,
    content: string,
    fallbackUpdatedAt: string,
  ): { summary: SessionSummary; messages: ChatMessage[] } {
    let title = '新对话';
    let createdAt = fallbackUpdatedAt;
    const messages: ChatMessage[] = [];

    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const record = JSON.parse(trimmed) as SessionMeta | ChatMessage;
        if ('type' in record && record.type === 'meta') {
          title = record.title || title;
          createdAt = record.createdAt || createdAt;
        } else if ('role' in record) {
          messages.push(record);
        }
      } catch {
        // Ignore corrupted trailing line so history stays readable
      }
    }

    if (title === '新对话') {
      const firstUser = messages.find((m) => m.role === 'user');
      if (firstUser?.content.trim()) {
        title = firstUser.content.trim().slice(0, 24);
      }
    }

    const lastMessage = messages.at(-1);
    return {
      summary: {
        id: sessionId,
        title,
        createdAt,
        updatedAt: lastMessage?.createdAt ?? fallbackUpdatedAt,
        messageCount: messages.length,
      },
      messages,
    };
  }
}
