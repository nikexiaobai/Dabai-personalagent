import type { AgentEvent, ApprovalRequest, GlobalEvent, PromptAttachmentInput } from '@dabai/shared';

/**
 * 微信通道所需的会话能力端口：
 * channels 属于下层子域，严禁直接 import session/runtime.ts，
 * 由 brain/index.ts 在启动时把 SessionRuntime 注入进来（结构兼容即可）。
 */
export interface WechatSessionPort {
  create(title?: string): { id: string };
  subscribe(sessionId: string, fn: (ev: AgentEvent) => void): () => void;
  abort(sessionId: string): boolean;
  listPendingApprovals(): ApprovalRequest[];
  resolveApproval(approvalId: string, decision: 'approve' | 'reject', note?: string): Promise<unknown>;
  prompt(sessionId: string, content: string, attachments?: PromptAttachmentInput[]): Promise<unknown>;
  emitGlobalEvent(ev: GlobalEvent): void;
}
