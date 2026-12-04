import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, ApprovalStatus, RiskTier } from '@dabai/shared';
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
      approvalRepo.resolveApproval(row.id, 'expired', '审批超时自动过期');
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
    db.prepare(
      `UPDATE approvals SET status = 'expired', decision_note = '审批超时自动过期', resolved_at = ? WHERE status = 'pending' AND expires_at <= ?`,
    ).run(now, now);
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
};
