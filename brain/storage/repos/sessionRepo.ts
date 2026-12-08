import { randomUUID } from 'node:crypto';
import type {
  Message,
  MessageAttachment,
  QueuedPrompt,
  RiskTier,
  SessionDetail,
  SessionStatus,
  SessionSummary,
  ToolCallRecord,
} from '@dabai/shared';
import { db, nowIso } from '../db.ts';
import { approvalRepo } from './approvalRepo.ts';
import { messageRepo } from './messageRepo.ts';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const sessionRepo = {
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

      const lastPayload = safeJsonParse<{ kind?: string; toolName?: string; riskTier?: RiskTier } | null>(
        lastCp?.payload_json,
        null,
      );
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
      messageRepo.checkpoint(
        s.id,
        `recovery-${Date.now()}`,
        nextStatus,
        token,
        ambiguousSideEffect ? '恢复检测到未闭合高危工具意图' : '启动崩溃恢复',
        ambiguousSideEffect ? { kind: 'ambiguous_side_effect_frozen', toolName: lastPayload?.toolName } : undefined,
      );
    }
    // 若重启前存在挂起的屏幕租约暂停状态，回收为 idle 并同步释放对应后台 Worker 任务
    db.prepare(
      `UPDATE tasks
       SET status = 'failed',
           attention_reason = '上次服务重启解除了屏幕接管暂停态，可点击「重新执行」继续推进',
           updated_at = ?
       WHERE status = 'needs_human'
         AND worker_session_id IN (SELECT id FROM sessions WHERE status = 'waiting_screen_lease')`,
    ).run(ts);
    db.prepare(
      `UPDATE sessions SET status = 'idle', lock_owner = NULL, lock_expires_at = NULL, updated_at = ? WHERE status = 'waiting_screen_lease'`,
    ).run(ts);

    return stale.length;
  },

  isFrozenByAmbiguousSideEffect(id: string): boolean {
    const s = db.prepare(`SELECT status FROM sessions WHERE id = ?`).get(id) as { status: SessionStatus } | undefined;
    if (s?.status !== 'error') return false;
    const lastCp = db
      .prepare(`SELECT summary, payload_json FROM checkpoints WHERE session_id = ? ORDER BY rowid DESC LIMIT 1`)
      .get(id) as { summary: string; payload_json: string | null } | undefined;
    if (!lastCp) return false;
    const payload = safeJsonParse<{ kind?: string } | null>(lastCp.payload_json, null);
    return (
      payload?.kind === 'ambiguous_side_effect_frozen' ||
      lastCp.summary === '恢复检测到未闭合高危工具意图'
    );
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
      isWorker: r.id.startsWith('worker-'),
      updatedAt: r.updated_at,
    }));
  },

  create(title = '新对话', id = `s-${randomUUID().slice(0, 8)}`, agentId = 'dabai'): SessionSummary {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO sessions (id, agent_id, title, status, fencing_token, created_at, updated_at) VALUES (?, ?, ?, 'idle', 0, ?, ?)`,
    ).run(id, agentId, title, ts, ts);
    return { id, agentId, title, status: 'idle', isWorker: id.startsWith('worker-'), updatedAt: ts };
  },

  ensureDefault(): SessionSummary {
    return (
      sessionRepo.list('dabai').find((s) => !s.isWorker) ??
      sessionRepo.create('新对话', undefined, 'dabai')
    );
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
      attachments_json: string | null;
      created_at: string;
    }>;

    const pendingApproval = approvalRepo.getPendingApprovalForSession(id);
    const effectiveStatus: SessionStatus =
      s.status === 'awaiting_approval' && !pendingApproval ? 'idle' : s.status;

    return {
      id: s.id,
      agentId: s.agent_id,
      title: s.title,
      status: effectiveStatus,
      isWorker: s.id.startsWith('worker-'),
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
        toolCalls: m.tool_calls_json ? safeJsonParse<ToolCallRecord[] | undefined>(m.tool_calls_json, undefined) : undefined,
        attachments: m.attachments_json
          ? safeJsonParse<MessageAttachment[] | undefined>(m.attachments_json, undefined)
          : undefined,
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

  remove(id: string): boolean {
    return Number(db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id).changes) > 0;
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
};
