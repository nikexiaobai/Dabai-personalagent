/** SSE 事件协议（会话级 AgentEvent 与全局 GlobalEvent） */
import type { ScreenLeaseState, SessionDetail } from './session';
import type { WechatBotStatus } from './wechat';

/**
 * 会话级极简 3 事件模型
 */
export type AgentEvent =
  | { type: 'session'; session: SessionDetail }
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'error'; sessionId: string; message: string };

/**
 * 全局主动提醒与角色变更事件流（GET /api/events）
 */
export type GlobalEvent =
  | {
      type: 'agent_notification';
      agentId: string;
      agentName: string;
      avatar: string;
      sessionId: string;
      preview: string;
      createdAt: string;
    }
  | {
      type: 'approval_requested';
      approvalId: string;
      agentId: string;
      agentName: string;
      avatar: string;
      sessionId: string;
      toolName: string;
      summary: string;
      createdAt: string;
    }
  | { type: 'screen_lease_changed'; lease: ScreenLeaseState }
  | { type: 'wechat_status_changed'; status: WechatBotStatus }
  | { type: 'tasks_changed' }
  | { type: 'agents_changed' };
