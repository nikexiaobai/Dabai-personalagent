import type { DatabaseSync } from 'node:sqlite';

function ensureColumn(db: DatabaseSync, table: string, column: string, def: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}

export function initSchema(db: DatabaseSync): void {
  // 必须最先设置 busy_timeout，避免多进程并发打开同一 SQLite 文件切换 WAL 时立即报 database is locked
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      tagline TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT 'assistant-amber',
      system_prompt TEXT NOT NULL,
      allowed_tools_json TEXT NOT NULL DEFAULT '[]',
      schedule_json TEXT,
      session_id TEXT,
      unread_count INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL DEFAULT 'dabai',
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
      scope TEXT NOT NULL DEFAULT 'global',
      scene TEXT NOT NULL,
      tier TEXT NOT NULL,
      summary TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
      uri UNINDEXED,
      scope UNINDEXED,
      summary,
      body,
      tokenize = 'trigram'
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      risk_tier TEXT NOT NULL,
      args_json TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decision_note TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      mandate TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'medium',
      trigger_source TEXT NOT NULL DEFAULT 'user_ui',
      due_at TEXT,
      source_session_id TEXT,
      worker_session_id TEXT,
      assignee_agent_id TEXT DEFAULT 'dabai',
      attention_reason TEXT,
      result_summary TEXT,
      timeline_json TEXT NOT NULL DEFAULT '[]',
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  ensureColumn(db, 'agents', 'notify_channels_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'sessions', 'sandbox_id', 'TEXT');
  ensureColumn(db, 'sessions', 'agent_id', "TEXT NOT NULL DEFAULT 'dabai'");
  ensureColumn(db, 'sessions', 'compaction_summary', 'TEXT');
  ensureColumn(db, 'sessions', 'compacted_until_msg_id', 'TEXT');
  ensureColumn(db, 'messages', 'parent_id', 'TEXT');
  ensureColumn(db, 'messages', 'attachments_json', 'TEXT');
  ensureColumn(db, 'memory_meta', 'scope', "TEXT NOT NULL DEFAULT 'global'");
  ensureColumn(db, 'tasks', 'mandate', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'tasks', 'kind', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn(db, 'tasks', 'trigger_source', "TEXT NOT NULL DEFAULT 'user_ui'");
  ensureColumn(db, 'tasks', 'worker_session_id', 'TEXT');
  ensureColumn(db, 'tasks', 'assignee_agent_id', "TEXT DEFAULT 'dabai'");
  ensureColumn(db, 'tasks', 'attention_reason', 'TEXT');
  ensureColumn(db, 'tasks', 'result_summary', 'TEXT');
  ensureColumn(db, 'tasks', 'timeline_json', "TEXT NOT NULL DEFAULT '[]'");

  // 若旧库 memory_fts 尚未启用中文 trigram 分词或缺少 scope 列，则平滑重建（由 ensureMemoryStore 自动回灌索引）
  const ftsSchemaRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'`)
    .get() as { sql?: string } | undefined;
  if (ftsSchemaRow?.sql && (!ftsSchemaRow.sql.includes('trigram') || !ftsSchemaRow.sql.includes('scope'))) {
    db.exec(`
      DROP TABLE IF EXISTS memory_fts;
      CREATE VIRTUAL TABLE memory_fts USING fts5(
        uri UNINDEXED,
        scope UNINDEXED,
        summary,
        body,
        tokenize = 'trigram'
      );
    `);
  }

  // 高频查询与外键关联索引（避免含大体积附件 base64 的 messages 表发生全表扫描）
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id);
    CREATE INDEX IF NOT EXISTS idx_checkpoints_session_id ON checkpoints(session_id);
    CREATE INDEX IF NOT EXISTS idx_approvals_session_status ON approvals(session_id, status);
    CREATE INDEX IF NOT EXISTS idx_sessions_agent_updated ON sessions(agent_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_worker_session ON tasks(worker_session_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
    CREATE INDEX IF NOT EXISTS idx_memory_meta_scope_updated ON memory_meta(scope, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_idempotency_created_at ON idempotency_keys(created_at);
  `);
}
