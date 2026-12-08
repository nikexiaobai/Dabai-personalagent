import { randomUUID } from 'node:crypto';
import type { Message, MessageAttachment, SessionStatus, ToolCallRecord } from '@dabai/shared';
import { db, nowIso, shortHash } from '../db.ts';

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const messageRepo = {
  // ---------- 幂等提交 ----------
  getIdempotent<T>(key: string): T | null {
    const row = db.prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`).get(key) as
      | { response_json: string }
      | undefined;
    return row ? safeParseJson<T | null>(row.response_json, null) : null;
  },

  saveIdempotent(key: string, sessionId: string, response: unknown): void {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (key, session_id, response_json, created_at) VALUES (?, ?, ?, ?)`,
    ).run(key, sessionId, JSON.stringify(response), nowIso());
  },

  pruneIdempotencyKeys(maxAgeMs = 24 * 3600_000): number {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    return Number(db.prepare(`DELETE FROM idempotency_keys WHERE created_at < ?`).run(cutoff).changes);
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
    const parentId = msg.parentId !== undefined ? msg.parentId : messageRepo.getLastMessageId(sessionId);
    db.prepare(
      `INSERT INTO messages (id, parent_id, session_id, role, content, status, delivery_mode, tool_calls_json, attachments_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      msg.id,
      parentId,
      sessionId,
      msg.role,
      msg.content,
      msg.status ?? 'done',
      msg.deliveryMode ?? null,
      msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
      msg.attachments && msg.attachments.length > 0 ? JSON.stringify(msg.attachments) : null,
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
          attachments_json: string | null;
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
      toolCalls: m.tool_calls_json ? safeParseJson<ToolCallRecord[] | undefined>(m.tool_calls_json, undefined) : undefined,
      attachments: m.attachments_json
        ? safeParseJson<MessageAttachment[] | undefined>(m.attachments_json, undefined)
        : undefined,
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

  deleteMessage(id: string): boolean {
    return Number(db.prepare(`DELETE FROM messages WHERE id = ?`).run(id).changes) > 0;
  },

  checkpoint(
    sessionId: string,
    runId: string,
    state: SessionStatus,
    token: number,
    summary: string,
    payload?: unknown,
  ): void {
    // 若会话在运行/中止竞态期间已被删除，安全跳过落盘避免外键异常拖垮主进程
    const exists = db.prepare(`SELECT 1 FROM sessions WHERE id = ?`).get(sessionId);
    if (!exists) return;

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
