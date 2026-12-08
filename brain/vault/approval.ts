import { createHash } from 'node:crypto';
import type { AgentProfile, ApprovalRequest } from '@dabai/shared';

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;
const SENSITIVE_ARG_KEY_RE = /(token|secret|password|passwd|api_?key|authorization|cookie)/i;

/**
 * 确定性规范化 JSON 序列化（递归按 key 排序），确保参数摘要哈希不受键顺序影响
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/**
 * 计算工具调用参数 SHA-256 摘要（绑定工具名 + 规范化参数）
 */
export function hashToolArgs(toolName: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(`${toolName}:${canonicalJson(args)}`).digest('hex');
}

function summarizeArgsPreview(args: Record<string, unknown>, maxLen = 180): string {
  const entries = Object.entries(args).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '';
  const parts = entries.map(([k, v]) => {
    if (SENSITIVE_ARG_KEY_RE.test(k)) return `${k}=[已脱敏]`;
    const raw = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : JSON.stringify(v);
    const shortVal = raw.length > 64 ? `${raw.slice(0, 64)}…` : raw;
    return `${k}=${shortVal}`;
  });
  const joined = parts.join(', ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen)}…` : joined;
}

export function formatApprovalSummary(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'write_workspace_file') {
    const path = typeof args.path === 'string' ? args.path : '未知路径';
    const contentLen = typeof args.content === 'string' ? args.content.length : 0;
    const mode = args.mode === 'append' ? '追加写入' : '覆写';
    return `${mode}工作区文件 ${path}（${contentLen} 字符）`;
  }
  const preview = summarizeArgsPreview(args);
  return preview ? `执行高危工具 ${toolName}（${preview}）` : `执行高危工具 ${toolName}`;
}

export interface ApprovalVerifyResult {
  ok: boolean;
  reason?: string;
  expired?: boolean;
}

/**
 * 审批放行前强校验：
 * 1. 审批单处于 pending 且未过期
 * 2. 参数 SHA-256 摘要与落库时完全一致（防篡改）
 * 3. 实时重算当前角色工具白名单权限（防撤权后越权执行）
 */
export function verifyApprovalForExecution(
  approval: ApprovalRequest,
  agent: AgentProfile | null,
  toolMap: ReadonlyMap<string, unknown>,
  nowMs = Date.now(),
): ApprovalVerifyResult {
  if (approval.status !== 'pending') {
    return { ok: false, reason: `审批单当前状态为 ${approval.status}，无法重复执行` };
  }

  const expMs = Date.parse(approval.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { ok: false, expired: true, reason: '审批单已过期，请重新发起任务' };
  }

  const recomputedHash = hashToolArgs(approval.toolName, approval.args);
  if (recomputedHash !== approval.argsHash) {
    return { ok: false, reason: '安全校验失败：工具参数摘要与审批记录不一致' };
  }

  const tool = toolMap.get(approval.toolName);
  if (!tool) {
    return { ok: false, reason: `工具 ${approval.toolName} 已不存在或已下线` };
  }

  const allowedTools = agent?.allowedTools ?? [];
  if (allowedTools.length > 0 && !allowedTools.includes(approval.toolName)) {
    return { ok: false, reason: `权限重算拦截：当前角色已无权调用 ${approval.toolName}` };
  }

  return { ok: true };
}
