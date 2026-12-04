import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Message,
  QueuedPrompt,
  SessionDetail,
  SessionStatus,
  SessionSummary,
  ToolCallRecord,
} from '@dabai/shared';

const DB_PATH = join(import.meta.dirname, 'dabai.db');
const nowIso = () => new Date().toISOString();
const shortHash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v ?? {})).digest('hex').slice(0, 16);

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    fencing_token INTEGER NOT NULL DEFAULT 0,
    lock_owner TEXT,
    lock_expires_at INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'done',
    delivery_mode TEXT,
    tool_calls_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS checkpoints (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    step INTEGER NOT NULL,
    state TEXT NOT NULL,
    fencing_token INTEGER NOT NULL,
    digest TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
  );
`);

export const sessionStore = {
  recoverOnStartup(): number {
    const stale = db
      .prepare(`SELECT id, fencing_token FROM sessions WHERE status = 'running'`)
      .all() as Array<{ id: string; fencing_token: number }>;

    const ts = nowIso();
    for (const s of stale) {
      db.prepare(
        `UPDATE messages SET status = 'aborted',
         content = CASE WHEN content = '' THEN '（上次进程中断，已安全恢复）' ELSE content || '\n\n（上次进程中断，已安全恢复）' END
         WHERE session_id = ? AND status = 'streaming'`,
      ).run(s.id);
      const token = s.fencing_token + 1;
      db.prepare(
        `UPDATE sessions SET status = 'idle', lock_owner = NULL, lock_expires_at = NULL, fencing_token = ?, updated_at = ? WHERE id = ?`,
      ).run(token, ts, s.id);
      this.checkpoint(s.id, `recovery-${Date.now()}`, 'idle', token, '启动崩溃恢复');
    }
    return stale.length;
  },

  list(): SessionSummary[] {
    const rows = db
      .prepare(`SELECT id, title, status, updated_at FROM sessions ORDER BY updated_at DESC`)
      .all() as Array<{ id: string; title: string; status: SessionStatus; updated_at: string }>;
    return rows.map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updated_at }));
  },

  create(title = '新对话', id = `s-${randomUUID().slice(0, 8)}`): SessionSummary {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO sessions (id, title, status, fencing_token, created_at, updated_at) VALUES (?, ?, 'idle', 0, ?, ?)`,
    ).run(id, title, ts, ts);
    return { id, title, status: 'idle', updatedAt: ts };
  },

  ensureDefault(): SessionSummary {
    return this.list()[0] ?? this.create();
  },

  getDetail(id: string, queue: QueuedPrompt[] = []): SessionDetail | null {
    const s = db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | { id: string; title: string; status: SessionStatus; fencing_token: number; updated_at: string }
      | undefined;
    if (!s) return null;

    const msgs = db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC`)
      .all(id) as Array<{
      id: string;
      role: 'user' | 'assistant';
      content: string;
      status: Message['status'];
      delivery_mode: Message['deliveryMode'] | null;
      tool_calls_json: string | null;
      created_at: string;
    }>;

    return {
      id: s.id,
      title: s.title,
      status: s.status,
      fencingToken: s.fencing_token,
      updatedAt: s.updated_at,
      queue,
      messages: msgs.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        status: m.status,
        deliveryMode: m.delivery_mode ?? undefined,
        toolCalls: m.tool_calls_json ? (JSON.parse(m.tool_calls_json) as ToolCallRecord[]) : undefined,
        createdAt: m.created_at,
      })),
    };
  },

  setTitle(id: string, title: string): void {
    db.prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`).run(title, nowIso(), id);
  },

  remove(id: string): boolean {
    return Number(db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id).changes) > 0;
  },

  acquireLock(id: string, owner: string, leaseMs = 60_000): number | null {
    const now = Date.now();
    const res = db
      .prepare(
        `UPDATE sessions SET status = 'running', lock_owner = ?, lock_expires_at = ?, fencing_token = fencing_token + 1, updated_at = ?
         WHERE id = ? AND (lock_owner IS NULL OR lock_expires_at < ?)`,
      )
      .run(owner, now + leaseMs, nowIso(), id, now);
    if (Number(res.changes) === 0) return null;
    const row = db.prepare(`SELECT fencing_token FROM sessions WHERE id = ?`).get(id) as { fencing_token: number };
    return row.fencing_token;
  },

  renewLock(id: string, owner: string, token: number, leaseMs = 60_000): void {
    db.prepare(
      `UPDATE sessions SET lock_expires_at = ? WHERE id = ? AND lock_owner = ? AND fencing_token = ?`,
    ).run(Date.now() + leaseMs, id, owner, token);
  },

  releaseLock(id: string, token: number, status: SessionStatus): void {
    db.prepare(
      `UPDATE sessions SET status = ?, lock_owner = NULL, lock_expires_at = NULL, updated_at = ? WHERE id = ? AND fencing_token = ?`,
    ).run(status, nowIso(), id, token);
  },

  addMessage(sessionId: string, msg: Omit<Message, 'createdAt'>): Message {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, status, delivery_mode, tool_calls_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      msg.id,
      sessionId,
      msg.role,
      msg.content,
      msg.status ?? 'done',
      msg.deliveryMode ?? null,
      msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
      ts,
    );
    db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(ts, sessionId);
    return { ...msg, createdAt: ts };
  },

  updateMessage(id: string, content: string, status: Message['status'], toolCalls?: ToolCallRecord[]): void {
    db.prepare(`UPDATE messages SET content = ?, status = ?, tool_calls_json = ? WHERE id = ?`).run(
      content,
      status ?? 'done',
      toolCalls && toolCalls.length > 0 ? JSON.stringify(toolCalls) : null,
      id,
    );
  },

  checkpoint(sessionId: string, runId: string, state: SessionStatus, token: number, summary: string, payload?: unknown): void {
    const { cnt } = db
      .prepare(`SELECT COUNT(*) AS cnt FROM checkpoints WHERE session_id = ?`)
      .get(sessionId) as { cnt: number };
    const step = cnt + 1;
    db.prepare(
      `INSERT INTO checkpoints (id, session_id, run_id, step, state, fencing_token, digest, summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `cp_${step}_${randomUUID().slice(0, 4)}`,
      sessionId,
      runId,
      step,
      state,
      token,
      shortHash({ sessionId, runId, step, state, token, payload }),
      summary,
      payload ? JSON.stringify(payload) : null,
      nowIso(),
    );
  },
};
