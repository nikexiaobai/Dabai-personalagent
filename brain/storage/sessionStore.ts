import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CheckpointRecord,
  Message,
  QueuedPrompt,
  SessionDetail,
  SessionStatus,
  SessionSummary,
  ToolExecutionRecord,
} from '@dabai/shared';

const DB_PATH = join(import.meta.dirname, 'dabai.db');

function sha256Short(input: unknown): string {
  const raw = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

interface SessionRow {
  id: string;
  title: string;
  status: SessionStatus;
  fencing_token: number;
  lock_owner: string | null;
  lock_expires_at: number | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'streaming' | 'done' | 'aborted' | 'error';
  delivery_mode: 'prompt' | 'steer' | 'follow_up' | null;
  tool_calls_json: string | null;
  created_at: string;
}

interface CheckpointRow {
  id: string;
  session_id: string;
  run_id: string;
  step: number;
  state: SessionStatus;
  fencing_token: number;
  digest: string;
  summary: string;
  created_at: string;
}

function rowToMessage(row: MessageRow): Message {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    status: row.status,
    deliveryMode: row.delivery_mode ?? undefined,
    toolCalls: row.tool_calls_json
      ? (JSON.parse(row.tool_calls_json) as ToolExecutionRecord[])
      : undefined,
    createdAt: row.created_at,
  };
}

function rowToCheckpoint(row: CheckpointRow): CheckpointRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    step: row.step,
    state: row.state,
    fencingToken: row.fencing_token,
    digest: row.digest,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

export class SessionStore {
  private readonly db: DatabaseSync;

  constructor(dbPath = DB_PATH) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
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

      CREATE INDEX IF NOT EXISTS idx_messages_session_created
        ON messages (session_id, created_at);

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

      CREATE INDEX IF NOT EXISTS idx_checkpoints_session_step
        ON checkpoints (session_id, step);
    `);
  }

  /**
   * Pi Durable 启动崩溃恢复：
   * 进程强杀/重启后，将遗留的 running 会话安全解锁并记录恢复检查点，严禁静默丢失或盲目重入
   */
  recoverStaleRunsOnStartup(): number {
    const staleRows = this.db
      .prepare(`SELECT id, fencing_token FROM sessions WHERE status = 'running'`)
      .all() as unknown as Array<{ id: string; fencing_token: number }>;

    if (staleRows.length === 0) return 0;

    const now = new Date().toISOString();
    for (const row of staleRows) {
      this.db
        .prepare(
          `UPDATE messages
           SET status = 'aborted',
               content = CASE WHEN content = '' THEN '（上次进程意外中断，已从检查点安全回收）' ELSE content || '\n\n（上次进程意外中断，已从检查点安全回收）' END
           WHERE session_id = ? AND status = 'streaming'`,
        )
        .run(row.id);

      const nextToken = row.fencing_token + 1;
      this.db
        .prepare(
          `UPDATE sessions
           SET status = 'idle', lock_owner = NULL, lock_expires_at = NULL, fencing_token = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextToken, now, row.id);

      this.appendCheckpoint({
        sessionId: row.id,
        runId: `recovery-${Date.now()}`,
        state: 'idle',
        fencingToken: nextToken,
        summary: '启动崩溃恢复：回收异常中断的单写者锁并保留历史检查点',
        payload: { recoveredAt: now },
      });
    }

    return staleRows.length;
  }

  ensureDefaultSession(): SessionSummary {
    const existing = this.listSessions();
    if (existing.length > 0) return existing[0];
    return this.createSession('新对话');
  }

  listSessions(): SessionSummary[] {
    const rows = this.db
      .prepare(`SELECT id, title, status, updated_at FROM sessions ORDER BY updated_at DESC`)
      .all() as unknown as Array<{
      id: string;
      title: string;
      status: SessionStatus;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      updatedAt: r.updated_at,
    }));
  }

  createSession(title = '新对话', customId?: string): SessionSummary {
    const id = customId || `s-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, status, fencing_token, created_at, updated_at)
         VALUES (?, ?, 'idle', 0, ?, ?)`,
      )
      .run(id, title, now, now);

    return { id, title, status: 'idle', updatedAt: now };
  }

  getSessionRow(sessionId: string): SessionRow | null {
    const row = this.db
      .prepare(`SELECT * FROM sessions WHERE id = ?`)
      .get(sessionId) as unknown as SessionRow | undefined;
    return row ?? null;
  }

  getSessionDetail(sessionId: string, queue: QueuedPrompt[] = []): SessionDetail | null {
    const session = this.getSessionRow(sessionId);
    if (!session) return null;

    const msgRows = this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC`)
      .all(sessionId) as unknown as MessageRow[];

    const cpRows = this.db
      .prepare(`SELECT * FROM checkpoints WHERE session_id = ? ORDER BY rowid ASC`)
      .all(sessionId) as unknown as CheckpointRow[];

    return {
      id: session.id,
      title: session.title,
      status: session.status,
      fencingToken: session.fencing_token,
      messages: msgRows.map(rowToMessage),
      checkpoints: cpRows.map(rowToCheckpoint),
      queue,
      updatedAt: session.updated_at,
    };
  }

  updateSessionTitle(sessionId: string, title: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`)
      .run(title, now, sessionId);
  }

  deleteSession(sessionId: string): boolean {
    const res = this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
    return Number(res.changes) > 0;
  }

  /**
   * 单写者租约锁（带 Fencing Token）
   */
  acquireLock(
    sessionId: string,
    ownerId: string,
    leaseMs = 60_000,
  ): { acquired: true; fencingToken: number } | { acquired: false } {
    const nowMs = Date.now();
    const expiresAt = nowMs + leaseMs;
    const nowIso = new Date(nowMs).toISOString();

    const result = this.db
      .prepare(
        `UPDATE sessions
         SET status = 'running',
             lock_owner = ?,
             lock_expires_at = ?,
             fencing_token = fencing_token + 1,
             updated_at = ?
         WHERE id = ?
           AND (lock_owner IS NULL OR lock_expires_at < ?)`,
      )
      .run(ownerId, expiresAt, nowIso, sessionId, nowMs);

    if (Number(result.changes) === 0) {
      return { acquired: false };
    }

    const row = this.getSessionRow(sessionId);
    return { acquired: true, fencingToken: row?.fencing_token ?? 1 };
  }

  renewLock(sessionId: string, ownerId: string, fencingToken: number, leaseMs = 60_000): boolean {
    const expiresAt = Date.now() + leaseMs;
    const result = this.db
      .prepare(
        `UPDATE sessions
         SET lock_expires_at = ?
         WHERE id = ? AND lock_owner = ? AND fencing_token = ?`,
      )
      .run(expiresAt, sessionId, ownerId, fencingToken);
    return Number(result.changes) > 0;
  }

  releaseLock(sessionId: string, fencingToken: number, nextStatus: SessionStatus): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sessions
         SET status = ?, lock_owner = NULL, lock_expires_at = NULL, updated_at = ?
         WHERE id = ? AND fencing_token = ?`,
      )
      .run(nextStatus, now, sessionId, fencingToken);
  }

  insertMessage(sessionId: string, message: Message): Message {
    const createdAt = message.createdAt || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, status, delivery_mode, tool_calls_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        sessionId,
        message.role,
        message.content,
        message.status ?? 'done',
        message.deliveryMode ?? null,
        message.toolCalls ? JSON.stringify(message.toolCalls) : null,
        createdAt,
      );

    this.db
      .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
      .run(createdAt, sessionId);

    return { ...message, createdAt };
  }

  updateMessage(
    messageId: string,
    patch: {
      content?: string;
      status?: 'streaming' | 'done' | 'aborted' | 'error';
      toolCalls?: ToolExecutionRecord[];
    },
  ): void {
    const existing = this.db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(messageId) as unknown as MessageRow | undefined;
    if (!existing) return;

    const nextContent = patch.content ?? existing.content;
    const nextStatus = patch.status ?? existing.status;
    const nextTools =
      patch.toolCalls !== undefined
        ? JSON.stringify(patch.toolCalls)
        : existing.tool_calls_json;

    this.db
      .prepare(
        `UPDATE messages SET content = ?, status = ?, tool_calls_json = ? WHERE id = ?`,
      )
      .run(nextContent, nextStatus, nextTools, messageId);
  }

  appendCheckpoint(params: {
    sessionId: string;
    runId: string;
    state: SessionStatus;
    fencingToken: number;
    summary: string;
    payload?: unknown;
  }): CheckpointRecord {
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM checkpoints WHERE session_id = ?`)
      .get(params.sessionId) as unknown as { cnt: number };
    const step = (countRow?.cnt ?? 0) + 1;
    const id = `cp_${String(step).padStart(3, '0')}_${randomUUID().slice(0, 4)}`;
    const createdAt = new Date().toISOString();
    const digest = sha256Short({
      sessionId: params.sessionId,
      runId: params.runId,
      step,
      state: params.state,
      fencingToken: params.fencingToken,
      payload: params.payload ?? null,
    });

    this.db
      .prepare(
        `INSERT INTO checkpoints (id, session_id, run_id, step, state, fencing_token, digest, summary, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.sessionId,
        params.runId,
        step,
        params.state,
        params.fencingToken,
        digest,
        params.summary,
        params.payload ? JSON.stringify(params.payload) : null,
        createdAt,
      );

    return {
      id,
      sessionId: params.sessionId,
      runId: params.runId,
      step,
      state: params.state,
      fencingToken: params.fencingToken,
      digest,
      summary: params.summary,
      createdAt,
    };
  }
}

export const sessionStore = new SessionStore();
