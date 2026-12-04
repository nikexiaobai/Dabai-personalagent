import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_AGENT_AVATAR,
  normalizeAgentAvatar,
  type AgentProfile,
  type AgentSchedule,
  type ApprovalRequest,
  type ApprovalStatus,
  type MemoryMeta,
  type MemoryScene,
  type MemoryScope,
  type MemoryTier,
  type Message,
  type NotificationChannelId,
  type QueuedPrompt,
  type RiskTier,
  type SessionDetail,
  type SessionStatus,
  type SessionSummary,
  type ToolCallRecord,
  type UpsertAgentRequest,
} from '@dabai/shared';

const DB_PATH = process.env.DABAI_DB_PATH?.trim() || join(import.meta.dirname, 'dabai.db');
mkdirSync(dirname(DB_PATH), { recursive: true });
const nowIso = () => new Date().toISOString();
const shortHash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v ?? {})).digest('hex').slice(0, 16);

const DEFAULT_DABAI_PROMPT = [
  '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。',
  '需要查看时间、项目文件、记忆详情或运行代码计算时优先调用可用工具，不要瞎猜。',
  '在沙箱中运行脚本或代码验证请调用 `sandbox_exec`（零密钥隔离环境）。',
].join('\n');

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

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
`);

function ensureColumn(table: string, column: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}
ensureColumn('agents', 'notify_channels_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('sessions', 'sandbox_id', 'TEXT');
ensureColumn('sessions', 'agent_id', "TEXT NOT NULL DEFAULT 'dabai'");
ensureColumn('sessions', 'compaction_summary', 'TEXT');
ensureColumn('sessions', 'compacted_until_msg_id', 'TEXT');
ensureColumn('messages', 'parent_id', 'TEXT');
ensureColumn('memory_meta', 'scope', "TEXT NOT NULL DEFAULT 'global'");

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

interface AgentRow {
  id: string;
  name: string;
  tagline: string;
  avatar: string;
  system_prompt: string;
  allowed_tools_json: string;
  notify_channels_json?: string | null;
  schedule_json: string | null;
  session_id: string | null;
  unread_count: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

interface ApprovalRow {
  id: string;
  session_id: string;
  agent_id: string;
  message_id: string;
  tool_call_id: string;
  tool_name: string;
  risk_tier: RiskTier;
  args_json: string;
  args_hash: string;
  summary: string;
  status: ApprovalStatus;
  decision_note: string | null;
  expires_at: string;
  created_at: string;
  resolved_at: string | null;
}

function rowToApproval(r: ApprovalRow): ApprovalRequest {
  return {
    id: r.id,
    sessionId: r.session_id,
    agentId: r.agent_id,
    messageId: r.message_id,
    toolCallId: r.tool_call_id,
    toolName: r.tool_name,
    riskTier: r.risk_tier,
    args: JSON.parse(r.args_json || '{}') as Record<string, unknown>,
    argsHash: r.args_hash,
    summary: r.summary,
    status: r.status,
    decisionNote: r.decision_note,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
  };
}

function rowToAgent(r: AgentRow): AgentProfile {
  return {
    id: r.id,
    name: r.name,
    tagline: r.tagline,
    avatar: r.avatar,
    systemPrompt: r.system_prompt,
    allowedTools: JSON.parse(r.allowed_tools_json || '[]') as string[],
    notifyChannels: JSON.parse(r.notify_channels_json || '[]') as NotificationChannelId[],
    schedule: r.schedule_json ? (JSON.parse(r.schedule_json) as AgentSchedule) : null,
    sessionId: r.session_id,
    unreadCount: r.unread_count,
    isDefault: r.is_default === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const sessionStore = {
  /**
   * 初始化内置主力大白 + 1 个开箱可试的「早间闹钟助手」示例角色（仅首次空表时写入）
   * 同时将历史遗留的工具型 emoji 头像（如 ⏰）平滑迁移为助手形象头像
   */
  ensureDefaultAgents(): void {
    const { cnt } = db.prepare(`SELECT COUNT(*) AS cnt FROM agents`).get() as { cnt: number };
    if (cnt > 0) {
      const rows = db.prepare(`SELECT id, avatar FROM agents WHERE is_default = 0`).all() as Array<{
        id: string;
        avatar: string;
      }>;
      const updateStmt = db.prepare(`UPDATE agents SET avatar = ?, updated_at = ? WHERE id = ?`);
      for (const row of rows) {
        const normalized = normalizeAgentAvatar(row.avatar);
        if (normalized !== row.avatar) {
          updateStmt.run(normalized, nowIso(), row.id);
        }
      }
      return;
    }

    const ts = nowIso();
    db.prepare(
      `INSERT INTO agents (id, name, tagline, avatar, system_prompt, allowed_tools_json, schedule_json, session_id, unread_count, is_default, created_at, updated_at)
       VALUES ('dabai', '大白', '主力个人助手', 'dabai', ?, '[]', NULL, NULL, 0, 1, ?, ?)`,
    ).run(DEFAULT_DABAI_PROMPT, ts, ts);

    // 预置一个示例专项角色，用户可随时编辑、关闭定时或删除
    this.createAgent({
      name: '早间闹钟助手',
      tagline: '每天早上 9 点叫醒并推送今日清单',
      avatar: DEFAULT_AGENT_AVATAR,
      systemPrompt: [
        '你是用户的专属「早间闹钟助手」，职责只有一件事：用简短、清爽、有行动力的话叫醒用户，并提醒今天最值得先做的 2-3 件事。',
        '每次触发时，先调用 get_current_time 获取当前日期星期，再调用 memory_search / memory_read 翻一下用户近期的短期意图与待办，整理成不超过 120 字的早间行动清单。',
      ].join('\n'),
      allowedTools: ['get_current_time', 'memory_search', 'memory_read'],
      schedule: {
        enabled: true,
        repeat: 'daily',
        time: '09:00',
        prompt: '早安！请查看当前日期和我的近期待办记忆，给我发一条简洁有力的早间起床提醒和今天最优先的行动建议。',
        lastTriggeredAt: null,
      },
    });
  },

  listAgents(): AgentProfile[] {
    const rows = db
      .prepare(`SELECT * FROM agents ORDER BY is_default DESC, created_at ASC`)
      .all() as unknown as AgentRow[];
    return rows.map(rowToAgent);
  },

  getAgent(id: string): AgentProfile | null {
    const row = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as unknown as AgentRow | undefined;
    return row ? rowToAgent(row) : null;
  },

  createAgent(req: UpsertAgentRequest): AgentProfile {
    const id = `agent-${randomUUID().slice(0, 8)}`;
    const sessionId = `s-role-${randomUUID().slice(0, 8)}`;
    const ts = nowIso();
    const name = req.name.trim();
    const tagline = (req.tagline ?? '').trim();
    const rawAvatar = req.avatar && req.avatar.length <= 120_000 ? req.avatar : DEFAULT_AGENT_AVATAR;
    const avatar = normalizeAgentAvatar(rawAvatar);
    const allowedTools = Array.isArray(req.allowedTools) ? req.allowedTools : [];
    const notifyChannels = Array.isArray(req.notifyChannels) ? [...new Set(req.notifyChannels)] : [];
    const schedule = req.schedule ?? null;

    // 专项角色固定绑定 1 条持续对话流（像微信联系人一样按时间往下排）
    db.prepare(
      `INSERT INTO sessions (id, agent_id, title, status, fencing_token, created_at, updated_at)
       VALUES (?, ?, ?, 'idle', 0, ?, ?)`,
    ).run(sessionId, id, name, ts, ts);

    db.prepare(
      `INSERT INTO agents (id, name, tagline, avatar, system_prompt, allowed_tools_json, notify_channels_json, schedule_json, session_id, unread_count, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    ).run(
      id,
      name,
      tagline,
      avatar,
      req.systemPrompt.trim(),
      JSON.stringify(allowedTools),
      JSON.stringify(notifyChannels),
      schedule ? JSON.stringify(schedule) : null,
      sessionId,
      ts,
      ts,
    );

    return this.getAgent(id)!;
  },

  updateAgent(id: string, req: Partial<UpsertAgentRequest>): AgentProfile | null {
    const existing = this.getAgent(id);
    if (!existing) return null;

    const ts = nowIso();
    const nextName = req.name !== undefined ? req.name.trim() || existing.name : existing.name;
    const nextTagline = req.tagline !== undefined ? req.tagline.trim() : existing.tagline;
    const nextAvatar =
      req.avatar !== undefined && req.avatar.length <= 120_000
        ? normalizeAgentAvatar(req.avatar)
        : existing.avatar;
    const nextPrompt = req.systemPrompt !== undefined ? req.systemPrompt.trim() : existing.systemPrompt;
    const nextTools = req.allowedTools !== undefined ? req.allowedTools : existing.allowedTools;
    const nextChannels =
      req.notifyChannels !== undefined ? [...new Set(req.notifyChannels)] : (existing.notifyChannels ?? []);
    const nextSchedule =
      req.schedule !== undefined
        ? req.schedule
          ? { ...req.schedule, lastTriggeredAt: existing.schedule?.lastTriggeredAt ?? null }
          : null
        : existing.schedule;

    db.prepare(
      `UPDATE agents
       SET name = ?, tagline = ?, avatar = ?, system_prompt = ?, allowed_tools_json = ?, notify_channels_json = ?, schedule_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextName,
      nextTagline,
      nextAvatar,
      nextPrompt,
      JSON.stringify(nextTools),
      JSON.stringify(nextChannels),
      nextSchedule ? JSON.stringify(nextSchedule) : null,
      ts,
      id,
    );

    if (existing.sessionId && nextName !== existing.name) {
      this.setTitle(existing.sessionId, nextName);
    }

    return this.getAgent(id);
  },

  deleteAgent(id: string): { deleted: boolean; sessionId: string | null } {
    const existing = this.getAgent(id);
    if (!existing || existing.isDefault) return { deleted: false, sessionId: null };
    db.prepare(`DELETE FROM agents WHERE id = ?`).run(id);
    if (existing.sessionId) {
      db.prepare(`DELETE FROM sessions WHERE id = ?`).run(existing.sessionId);
    }
    return { deleted: true, sessionId: existing.sessionId };
  },

  incrementAgentUnread(id: string): void {
    db.prepare(`UPDATE agents SET unread_count = unread_count + 1, updated_at = ? WHERE id = ?`).run(nowIso(), id);
  },

  clearAgentUnread(id: string): void {
    db.prepare(`UPDATE agents SET unread_count = 0 WHERE id = ?`).run(id);
  },

  markAgentTriggered(id: string, triggeredIso: string): void {
    const agent = this.getAgent(id);
    if (!agent?.schedule) return;
    const updated: AgentSchedule = { ...agent.schedule, lastTriggeredAt: triggeredIso };
    db.prepare(`UPDATE agents SET schedule_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(updated),
      triggeredIso,
      id,
    );
  },

  // ---------- 崩溃恢复 ----------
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
      this.checkpoint(
        s.id,
        `recovery-${Date.now()}`,
        nextStatus,
        token,
        ambiguousSideEffect ? '恢复检测到未闭合高危工具意图' : '启动崩溃恢复',
      );
    }
    return stale.length;
  },

  // ---------- 会话管理 ----------
  list(agentId?: string): SessionSummary[] {
    const rows = (
      agentId
        ? db
            .prepare(`SELECT id, agent_id, title, status, updated_at FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC`)
            .all(agentId)
        : db
            .prepare(`SELECT id, agent_id, title, status, updated_at FROM sessions ORDER BY updated_at DESC`)
            .all()
    ) as Array<{ id: string; agent_id: string; title: string; status: SessionStatus; updated_at: string }>;

    return rows.map((r) => ({
      id: r.id,
      agentId: r.agent_id,
      title: r.title,
      status: r.status,
      updatedAt: r.updated_at,
    }));
  },

  create(title = '新对话', id = `s-${randomUUID().slice(0, 8)}`, agentId = 'dabai'): SessionSummary {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO sessions (id, agent_id, title, status, fencing_token, created_at, updated_at) VALUES (?, ?, ?, 'idle', 0, ?, ?)`,
    ).run(id, agentId, title, ts, ts);
    return { id, agentId, title, status: 'idle', updatedAt: ts };
  },

  ensureDefault(): SessionSummary {
    return this.list('dabai')[0] ?? this.create('新对话', undefined, 'dabai');
  },

  getDetail(id: string, queue: QueuedPrompt[] = []): SessionDetail | null {
    const s = db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | {
          id: string;
          agent_id: string;
          title: string;
          status: SessionStatus;
          fencing_token: number;
          sandbox_id: string | null;
          compaction_summary: string | null;
          compacted_until_msg_id: string | null;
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

    const pendingApproval = this.getPendingApprovalForSession(id);
    const effectiveStatus: SessionStatus =
      s.status === 'awaiting_approval' && !pendingApproval ? 'idle' : s.status;

    return {
      id: s.id,
      agentId: s.agent_id,
      title: s.title,
      status: effectiveStatus,
      fencingToken: s.fencing_token,
      sandboxId: s.sandbox_id,
      compactionSummary: s.compaction_summary,
      compactedUntilMsgId: s.compacted_until_msg_id,
      pendingApproval,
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

  getCompactionState(id: string): { summary: string | null; untilMsgId: string | null } {
    const row = db
      .prepare(`SELECT compaction_summary, compacted_until_msg_id FROM sessions WHERE id = ?`)
      .get(id) as { compaction_summary: string | null; compacted_until_msg_id: string | null } | undefined;
    return {
      summary: row?.compaction_summary ?? null,
      untilMsgId: row?.compacted_until_msg_id ?? null,
    };
  },

  saveCompactionState(id: string, summary: string, untilMsgId: string): void {
    db.prepare(
      `UPDATE sessions SET compaction_summary = ?, compacted_until_msg_id = ?, updated_at = ? WHERE id = ?`,
    ).run(summary, untilMsgId, nowIso(), id);
  },

  getSandboxId(id: string): string | null {
    const row = db.prepare(`SELECT sandbox_id FROM sessions WHERE id = ?`).get(id) as
      | { sandbox_id: string | null }
      | undefined;
    return row?.sandbox_id ?? null;
  },

  listBoundSandboxes(): Array<{ id: string; sandboxId: string; status: SessionStatus; updatedAt: string }> {
    const rows = db
      .prepare(`SELECT id, sandbox_id, status, updated_at FROM sessions WHERE sandbox_id IS NOT NULL AND sandbox_id != ''`)
      .all() as Array<{ id: string; sandbox_id: string; status: SessionStatus; updated_at: string }>;
    return rows.map((r) => ({
      id: r.id,
      sandboxId: r.sandbox_id,
      status: r.status,
      updatedAt: r.updated_at,
    }));
  },

  close(): void {
    try {
      db.close();
    } catch {
      // already closed
    }
  },

  remove(id: string): boolean {
    return Number(db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id).changes) > 0;
  },

  // ---------- 幂等提交 ----------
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

  getMessage(id: string): Message | null {
    const m = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as
      | {
          id: string;
          parent_id: string | null;
          role: 'user' | 'assistant';
          content: string;
          status: Message['status'];
          delivery_mode: Message['deliveryMode'] | null;
          tool_calls_json: string | null;
          created_at: string;
        }
      | undefined;
    if (!m) return null;
    return {
      id: m.id,
      parentId: m.parent_id,
      role: m.role,
      content: m.content,
      status: m.status,
      deliveryMode: m.delivery_mode ?? undefined,
      toolCalls: m.tool_calls_json ? (JSON.parse(m.tool_calls_json) as ToolCallRecord[]) : undefined,
      createdAt: m.created_at,
    };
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

  // ---------- L3 高危参数摘要审批单 ----------
  createApproval(params: {
    sessionId: string;
    agentId: string;
    messageId: string;
    toolCallId: string;
    toolName: string;
    riskTier: RiskTier;
    args: Record<string, unknown>;
    argsHash: string;
    summary: string;
    expiresAt: string;
  }): ApprovalRequest {
    const id = `apr-${randomUUID().slice(0, 8)}`;
    const ts = nowIso();
    db.prepare(
      `INSERT INTO approvals (id, session_id, agent_id, message_id, tool_call_id, tool_name, risk_tier, args_json, args_hash, summary, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      id,
      params.sessionId,
      params.agentId,
      params.messageId,
      params.toolCallId,
      params.toolName,
      params.riskTier,
      JSON.stringify(params.args),
      params.argsHash,
      params.summary,
      params.expiresAt,
      ts,
    );
    return this.getApproval(id)!;
  },

  getApproval(id: string): ApprovalRequest | null {
    const row = db.prepare(`SELECT * FROM approvals WHERE id = ?`).get(id) as unknown as ApprovalRow | undefined;
    return row ? rowToApproval(row) : null;
  },

  getPendingApprovalForSession(sessionId: string): ApprovalRequest | null {
    const row = db
      .prepare(`SELECT * FROM approvals WHERE session_id = ? AND status = 'pending' ORDER BY rowid DESC LIMIT 1`)
      .get(sessionId) as unknown as ApprovalRow | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.resolveApproval(row.id, 'expired', '审批超时自动过期');
      db.prepare(`UPDATE sessions SET status = 'idle', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`).run(
        nowIso(),
        sessionId,
      );
      return null;
    }
    return rowToApproval(row);
  },

  listPendingApprovals(): ApprovalRequest[] {
    const now = nowIso();
    db.prepare(`UPDATE approvals SET status = 'expired', decision_note = '审批超时自动过期', resolved_at = ? WHERE status = 'pending' AND expires_at <= ?`).run(
      now,
      now,
    );
    const rows = db
      .prepare(`SELECT * FROM approvals WHERE status = 'pending' ORDER BY rowid DESC`)
      .all() as unknown as ApprovalRow[];
    return rows.map(rowToApproval);
  },

  resolveApproval(id: string, status: Exclude<ApprovalStatus, 'pending'>, note?: string | null): boolean {
    const ts = nowIso();
    const res = db
      .prepare(`UPDATE approvals SET status = ?, decision_note = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`)
      .run(status, note ?? null, ts, id);
    return Number(res.changes) > 0;
  },

  // ---------- Memory 元数据（MemCube CAS）与中文 Trigram FTS5 索引 ----------
  upsertMemoryMeta(params: {
    uri: string;
    scope?: MemoryScope;
    scene: MemoryScene;
    tier: MemoryTier;
    summary: string;
    body: string;
    expectedVersion?: number;
    expiresAt?: string | null;
  }): MemoryMeta {
    const ts = nowIso();
    const existing = db.prepare(`SELECT scope, version, hit_count FROM memory_meta WHERE uri = ?`).get(params.uri) as
      | { scope: MemoryScope; version: number; hit_count: number }
      | undefined;

    if (params.expectedVersion !== undefined && existing && existing.version !== params.expectedVersion) {
      throw new Error(`记忆版本冲突 (CAS): ${params.uri} 当前为 v${existing.version}，预期 v${params.expectedVersion}`);
    }

    const scope: MemoryScope = params.scope ?? existing?.scope ?? 'global';
    const nextVersion = existing ? existing.version + 1 : 1;
    const hitCount = existing?.hit_count ?? 0;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO memory_meta (uri, scope, scene, tier, summary, version, expires_at, hit_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(uri) DO UPDATE SET
           scope = excluded.scope,
           scene = excluded.scene,
           tier = excluded.tier,
           summary = excluded.summary,
           version = excluded.version,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      ).run(params.uri, scope, params.scene, params.tier, params.summary, nextVersion, params.expiresAt ?? null, hitCount, ts);

      db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(params.uri);
      db.prepare(`INSERT INTO memory_fts (uri, scope, summary, body) VALUES (?, ?, ?, ?)`).run(
        params.uri,
        scope,
        params.summary,
        params.body,
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    return {
      uri: params.uri,
      scope,
      scene: params.scene,
      tier: params.tier,
      summary: params.summary,
      version: nextVersion,
      expiresAt: params.expiresAt ?? null,
      hitCount,
      updatedAt: ts,
    };
  },

  reindexMemoryFtsEntry(uri: string, scope: MemoryScope, summary: string, body: string): void {
    db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(uri);
    db.prepare(`INSERT INTO memory_fts (uri, scope, summary, body) VALUES (?, ?, ?, ?)`).run(uri, scope, summary, body);
  },

  countMemoryFts(): number {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM memory_fts`).get() as { cnt: number };
    return row.cnt;
  },

  getMemoryMeta(uri: string): MemoryMeta | null {
    const r = db.prepare(`SELECT * FROM memory_meta WHERE uri = ?`).get(uri) as
      | {
          uri: string;
          scope: MemoryScope;
          scene: MemoryScene;
          tier: MemoryTier;
          summary: string;
          version: number;
          expires_at: string | null;
          hit_count: number;
          updated_at: string;
        }
      | undefined;
    if (!r) return null;
    return {
      uri: r.uri,
      scope: r.scope || 'global',
      scene: r.scene,
      tier: r.tier,
      summary: r.summary,
      version: r.version,
      expiresAt: r.expires_at,
      hitCount: r.hit_count,
      updatedAt: r.updated_at,
    };
  },

  listMemoryMeta(scopes?: readonly MemoryScope[]): MemoryMeta[] {
    const rows = (
      scopes && scopes.length > 0
        ? db
            .prepare(
              `SELECT * FROM memory_meta WHERE scope IN (${scopes.map(() => '?').join(', ')}) ORDER BY updated_at DESC`,
            )
            .all(...scopes)
        : db.prepare(`SELECT * FROM memory_meta ORDER BY updated_at DESC`).all()
    ) as Array<{
      uri: string;
      scope: MemoryScope;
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
      scope: r.scope || 'global',
      scene: r.scene,
      tier: r.tier,
      summary: r.summary,
      version: r.version,
      expiresAt: r.expires_at,
      hitCount: r.hit_count,
      updatedAt: r.updated_at,
    }));
  },

  searchMemoryUris(query: string, options?: { scopes?: readonly MemoryScope[]; limit?: number }): string[] {
    const limit = options?.limit ?? 6;
    const scopes = options?.scopes && options.scopes.length > 0 ? [...new Set(options.scopes)] : null;
    const clean = query.trim().replace(/["'*():]/g, ' ').replace(/\s+/g, ' ');
    if (!clean) return [];

    const scopeClause = scopes ? ` AND scope IN (${scopes.map(() => '?').join(', ')})` : '';
    const scopeArgs = scopes ?? [];

    // 中文 / 英文 3 字以上优先走 SQLite FTS5 trigram 倒排检索（按 BM25 相关性排序）
    const tokens = clean.split(' ').filter((t) => t.length >= 3);
    if (tokens.length > 0) {
      const andExpr = tokens.map((t) => `"${t}"`).join(' AND ');
      try {
        const ftsRows = db
          .prepare(
            `SELECT uri FROM memory_fts WHERE memory_fts MATCH ?${scopeClause} ORDER BY bm25(memory_fts) LIMIT ?`,
          )
          .all(andExpr, ...scopeArgs, limit) as Array<{ uri: string }>;
        if (ftsRows.length > 0) return ftsRows.map((r) => r.uri);

        if (tokens.length > 1) {
          const orExpr = tokens.map((t) => `"${t}"`).join(' OR ');
          const orRows = db
            .prepare(
              `SELECT uri FROM memory_fts WHERE memory_fts MATCH ?${scopeClause} ORDER BY bm25(memory_fts) LIMIT ?`,
            )
            .all(orExpr, ...scopeArgs, limit) as Array<{ uri: string }>;
          if (orRows.length > 0) return orRows.map((r) => r.uri);
        }
      } catch {
        // ignore FTS syntax edge cases
      }
    }

    // 1-2 字短词或兜底查询走 LIKE 子串匹配（同样严格受 scope 隔离约束）
    const pattern = `%${clean}%`;
    const fallback = db
      .prepare(
        `SELECT uri FROM memory_fts WHERE (summary LIKE ? OR body LIKE ?)${scopeClause} LIMIT ?`,
      )
      .all(pattern, pattern, ...scopeArgs, limit) as Array<{ uri: string }>;
    return fallback.map((r) => r.uri);
  },

  bumpMemoryHit(uri: string): void {
    db.prepare(`UPDATE memory_meta SET hit_count = hit_count + 1 WHERE uri = ?`).run(uri);
  },

  deleteMemoryMeta(uri: string): boolean {
    db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(uri);
    return Number(db.prepare(`DELETE FROM memory_meta WHERE uri = ?`).run(uri).changes) > 0;
  },
};
