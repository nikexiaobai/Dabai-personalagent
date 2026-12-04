import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  MemoryMeta,
  MemoryScene,
  MemoryTier,
  Message,
  QueuedPrompt,
  RiskTier,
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
    sandbox_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    parent_id TEXT,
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

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS memory_meta (
    uri TEXT PRIMARY KEY,
    scene TEXT NOT NULL,
    tier TEXT NOT NULL,
    summary TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT,
    hit_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    uri UNINDEXED,
    summary,
    body
  );
`);

// 平滑兼容已存在的旧版 dabai.db：按需补列
function ensureColumn(table: string, column: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}
ensureColumn('sessions', 'sandbox_id', 'TEXT');
ensureColumn('messages', 'parent_id', 'TEXT');

export const sessionStore = {
  /**
   * Pi Durable 启动崩溃恢复 + Effect Sandwich 检测：
   * 若存在未闭合的 L2/L3 tool_intent 检查点，明确向会话注入中断警告，严禁静默盲目重跑
   */
  recoverOnStartup(): number {
    const stale = db
      .prepare(`SELECT id, fencing_token FROM sessions WHERE status = 'running'`)
      .all() as Array<{ id: string; fencing_token: number }>;

    const ts = nowIso();
    for (const s of stale) {
      const lastCp = db
        .prepare(`SELECT summary, payload_json FROM checkpoints WHERE session_id = ? ORDER BY rowid DESC LIMIT 1`)
        .get(s.id) as { summary: string; payload_json: string | null } | undefined;

      const lastPayload = lastCp?.payload_json
        ? (JSON.parse(lastCp.payload_json) as { kind?: string; toolName?: string; riskTier?: RiskTier })
        : null;
      const ambiguousSideEffect =
        lastPayload?.kind === 'tool_intent' &&
        (lastPayload.riskTier === 'L2' || lastPayload.riskTier === 'L3');

      const notice = ambiguousSideEffect
        ? `（上次进程在执行 ${lastPayload.toolName} [${lastPayload.riskTier}] 中途意外中断，外部副作用结果未确认，已冻结禁止盲目重试，请核对后继续）`
        : '（上次进程意外中断，已从 SQLite 检查点安全回收）';

      db.prepare(
        `UPDATE messages SET status = 'aborted',
         content = CASE WHEN content = '' THEN ? ELSE content || '\n\n' || ? END
         WHERE session_id = ? AND status = 'streaming'`,
      ).run(notice, notice, s.id);

      const token = s.fencing_token + 1;
      const nextStatus: SessionStatus = ambiguousSideEffect ? 'error' : 'idle';
      db.prepare(
        `UPDATE sessions SET status = ?, lock_owner = NULL, lock_expires_at = NULL, fencing_token = ?, updated_at = ? WHERE id = ?`,
      ).run(nextStatus, token, ts, s.id);
      this.checkpoint(s.id, `recovery-${Date.now()}`, nextStatus, token, ambiguousSideEffect ? '恢复检测到未闭合高危工具意图' : '启动崩溃恢复');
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
      | {
          id: string;
          title: string;
          status: SessionStatus;
          fencing_token: number;
          sandbox_id: string | null;
          updated_at: string;
        }
      | undefined;
    if (!s) return null;

    const msgs = db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC`)
      .all(id) as Array<{
      id: string;
      parent_id: string | null;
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
      sandboxId: s.sandbox_id,
      updatedAt: s.updated_at,
      queue,
      messages: msgs.map((m) => ({
        id: m.id,
        parentId: m.parent_id,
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

  setSandboxId(id: string, sandboxId: string | null): void {
    db.prepare(`UPDATE sessions SET sandbox_id = ?, updated_at = ? WHERE id = ?`).run(sandboxId, nowIso(), id);
  },

  getSandboxId(id: string): string | null {
    const row = db.prepare(`SELECT sandbox_id FROM sessions WHERE id = ?`).get(id) as
      | { sandbox_id: string | null }
      | undefined;
    return row?.sandbox_id ?? null;
  },

  remove(id: string): boolean {
    return Number(db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id).changes) > 0;
  },

  // ---------- 幂等提交（Pi Durable requestId） ----------
  getIdempotent<T>(key: string): T | null {
    const row = db.prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`).get(key) as
      | { response_json: string }
      | undefined;
    return row ? (JSON.parse(row.response_json) as T) : null;
  },

  saveIdempotent(key: string, sessionId: string, response: unknown): void {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (key, session_id, response_json, created_at) VALUES (?, ?, ?, ?)`,
    ).run(key, sessionId, JSON.stringify(response), nowIso());
  },

  // ---------- 单写者租约锁 ----------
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

  // ---------- 树状消息与检查点 ----------
  getLastMessageId(sessionId: string): string | null {
    const row = db
      .prepare(`SELECT id FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT 1`)
      .get(sessionId) as { id: string } | undefined;
    return row?.id ?? null;
  },

  addMessage(sessionId: string, msg: Omit<Message, 'createdAt'>): Message {
    const ts = nowIso();
    const parentId = msg.parentId !== undefined ? msg.parentId : this.getLastMessageId(sessionId);
    db.prepare(
      `INSERT INTO messages (id, parent_id, session_id, role, content, status, delivery_mode, tool_calls_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      msg.id,
      parentId,
      sessionId,
      msg.role,
      msg.content,
      msg.status ?? 'done',
      msg.deliveryMode ?? null,
      msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
      ts,
    );
    db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(ts, sessionId);
    return { ...msg, parentId, createdAt: ts };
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

  // ---------- Memory 元数据（MemCube CAS）与 FTS5 索引 ----------
  upsertMemoryMeta(params: {
    uri: string;
    scene: MemoryScene;
    tier: MemoryTier;
    summary: string;
    body: string;
    expectedVersion?: number;
    expiresAt?: string | null;
  }): MemoryMeta {
    const ts = nowIso();
    const existing = db.prepare(`SELECT version, hit_count FROM memory_meta WHERE uri = ?`).get(params.uri) as
      | { version: number; hit_count: number }
      | undefined;

    if (params.expectedVersion !== undefined && existing && existing.version !== params.expectedVersion) {
      throw new Error(`记忆版本冲突 (CAS): ${params.uri} 当前为 v${existing.version}，预期 v${params.expectedVersion}`);
    }

    const nextVersion = existing ? existing.version + 1 : 1;
    const hitCount = existing?.hit_count ?? 0;

    db.prepare(
      `INSERT INTO memory_meta (uri, scene, tier, summary, version, expires_at, hit_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uri) DO UPDATE SET
         scene = excluded.scene,
         tier = excluded.tier,
         summary = excluded.summary,
         version = excluded.version,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    ).run(params.uri, params.scene, params.tier, params.summary, nextVersion, params.expiresAt ?? null, hitCount, ts);

    db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(params.uri);
    db.prepare(`INSERT INTO memory_fts (uri, summary, body) VALUES (?, ?, ?)`).run(params.uri, params.summary, params.body);

    return {
      uri: params.uri,
      scene: params.scene,
      tier: params.tier,
      summary: params.summary,
      version: nextVersion,
      expiresAt: params.expiresAt ?? null,
      hitCount,
      updatedAt: ts,
    };
  },

  listMemoryMeta(): MemoryMeta[] {
    const rows = db
      .prepare(`SELECT * FROM memory_meta ORDER BY updated_at DESC`)
      .all() as Array<{
      uri: string;
      scene: MemoryScene;
      tier: MemoryTier;
      summary: string;
      version: number;
      expires_at: string | null;
      hit_count: number;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      uri: r.uri,
      scene: r.scene,
      tier: r.tier,
      summary: r.summary,
      version: r.version,
      expiresAt: r.expires_at,
      hitCount: r.hit_count,
      updatedAt: r.updated_at,
    }));
  },

  searchMemoryUris(query: string, limit = 6): string[] {
    const clean = query.trim().replace(/["'*():]/g, ' ');
    if (!clean) return [];

    // 优先尝试 FTS5；中文短语兜底走 LIKE 确保 100% 召回
    try {
      const ftsRows = db
        .prepare(`SELECT uri FROM memory_fts WHERE memory_fts MATCH ? LIMIT ?`)
        .all(clean, limit) as Array<{ uri: string }>;
      if (ftsRows.length > 0) return ftsRows.map((r) => r.uri);
    } catch {
      // ignore FTS syntax edge cases
    }

    const pattern = `%${clean}%`;
    const fallback = db
      .prepare(`SELECT uri FROM memory_fts WHERE summary LIKE ? OR body LIKE ? LIMIT ?`)
      .all(pattern, pattern, limit) as Array<{ uri: string }>;
    return fallback.map((r) => r.uri);
  },

  bumpMemoryHit(uri: string): void {
    db.prepare(`UPDATE memory_meta SET hit_count = hit_count + 1 WHERE uri = ?`).run(uri);
  },
};
