/** 会话、消息、附件、工具调用与 L3 审批 */
import type { DeliveryMode, PromptMode, RiskTier } from './common';

export type SessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'waiting_screen_lease'
  | 'completed'
  | 'error';
export type AttachmentKind = 'image' | 'pdf' | 'spreadsheet' | 'document';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ToolCallRecord {
  id: string;
  name: string;
  riskTier?: RiskTier;
  args: Record<string, unknown>;
  status: 'running' | 'awaiting_approval' | 'success' | 'error' | 'rejected';
  result?: string;
  durationMs?: number;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  agentId: string;
  messageId: string;
  toolCallId: string;
  toolName: string;
  riskTier: RiskTier;
  args: Record<string, unknown>;
  argsHash: string;
  summary: string;
  status: ApprovalStatus;
  decisionNote?: string | null;
  expiresAt: string;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface ResolveApprovalRequest {
  decision: 'approve' | 'reject';
  note?: string;
}

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
  /** 图片类附件：压缩后的 data:image/... URL（用于前端缩略图展示与视觉透传） */
  dataUrl?: string;
  /** 文档/PDF/表格类附件：后端解析出的文本内容 */
  extractedText?: string;
  /** 简短附加信息（如 "3 页 PDF"、"42 行表格"） */
  meta?: string;
}

export interface PromptAttachmentInput {
  name: string;
  mimeType: string;
  /** 纯 base64 或 data:...;base64,... */
  base64: string;
  size?: number;
}

export interface ScreenLeaseState {
  active: boolean;
  holderSessionId: string | null;
  holderAgentName: string | null;
  pausedByHuman: boolean;
  pauseReason: string | null;
  acquiredAt: string | null;
  expiresAt: string | null;
  burnedScreenshots: number;
}

export interface Message {
  id: string;
  parentId?: string | null;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'aborted' | 'error';
  deliveryMode?: DeliveryMode;
  toolCalls?: ToolCallRecord[];
  attachments?: MessageAttachment[];
  createdAt?: string;
}

export interface QueuedPrompt {
  id: string;
  mode: PromptMode;
  content: string;
  attachments?: MessageAttachment[];
}

export interface SessionSummary {
  id: string;
  agentId: string;
  title: string;
  status: SessionStatus;
  /** true 表示该会话是由 Super-Agent Router 派发的独立后台 Worker 执行会话 */
  isWorker?: boolean;
  updatedAt: string;
}

export interface SessionDetail extends SessionSummary {
  fencingToken: number;
  sandboxId?: string | null;
  compactionSummary?: string | null;
  compactedUntilMsgId?: string | null;
  pendingApproval?: ApprovalRequest | null;
  screenLease?: ScreenLeaseState;
  messages: Message[];
  queue: QueuedPrompt[];
}

export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const MAX_ATTACHMENT_RAW_BYTES = 8 * 1024 * 1024;

export interface SendPromptRequest {
  requestId?: string;
  content?: string;
  mode?: PromptMode;
  attachments?: PromptAttachmentInput[];
}

export interface SendPromptResponse {
  accepted: boolean;
  delivery: DeliveryMode;
  deduplicated?: boolean;
}
