import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, ApprovalStatus, RiskTier, ToolCallRecord } from '@dabai/shared';
import { db, nowIso } from '../db.ts';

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

function safeParseRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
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
    args: safeParseRecord(r.args_json),
    argsHash: r.args_hash,
    summary: r.summary,
    status: r.status,
    decisionNote: r.decision_note,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
  };
}

function finalizeExpiredApprovalRow(row: ApprovalRow, ts: string): void {
  const changed = Number(
    db
      .prepare(
        `UPDATE approvals SET status = 'expired', decision_note = '审批超时自动过期', resolved_at = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(ts, row.id).changes,
  );
  if (changed === 0) return;

  db.prepare(`UPDATE sessions SET status = 'idle', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`).run(
    ts,
    row.session_id,
  );

  const msg = db
    .prepare(`SELECT tool_calls_json FROM messages WHERE id = ?`)
    .get(row.message_id) as { tool_calls_json: string | null } | undefined;
  if (msg?.tool_calls_json) {
    try {
      const list = JSON.parse(msg.tool_calls_json) as ToolCallRecord[];
      if (Array.isArray(list)) {
        const next = list.map((tc) =>
          tc.id === row.tool_call_id && tc.status === 'awaiting_approval'
            ? { ...tc, status: 'error' as const, result: '审批超时已自动过期' }
            : tc,
        );
        db.prepare(`UPDATE messages SET tool_calls_json = ? WHERE id = ?`).run(JSON.stringify(next), row.message_id);
      }
    } catch {
      // ignore corrupted tool_calls_json
    }
  }

  if (row.session_id.startsWith('worker-')) {
    db.prepare(
      `UPDATE tasks
       SET status = 'failed', attention_reason = 'L3 高危操作审批已超时过期，可点击重新执行', updated_at = ?
       WHERE worker_session_id = ? AND status = 'needs_human'`,
    ).run(ts, row.session_id);
  }
}

export const approvalRepo = {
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
    return approvalRepo.getApproval(id)!;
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
      finalizeExpiredApprovalRow(row, nowIso());
      return null;
    }
    return rowToApproval(row);
  },

  listPendingApprovals(): ApprovalRequest[] {
    const nowMs = Date.now();
    const ts = new Date(nowMs).toISOString();
    const pendingRows = db
      .prepare(`SELECT * FROM approvals WHERE status = 'pending' ORDER BY rowid DESC`)
      .all() as unknown as ApprovalRow[];
    const active: ApprovalRequest[] = [];
    for (const row of pendingRows) {
      if (Date.parse(row.expires_at) <= nowMs) {
        finalizeExpiredApprovalRow(row, ts);
      } else {
        active.push(rowToApproval(row));
      }
    }
    return active;
  },

  resolveApproval(id: string, status: Exclude<ApprovalStatus, 'pending'>, note?: string | null): boolean {
    const ts = nowIso();
    const res = db
      .prepare(`UPDATE approvals SET status = ?, decision_note = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`)
      .run(status, note ?? null, ts, id);
    return Number(res.changes) > 0;
  },
};
