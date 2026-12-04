export type SessionStatus = 'idle' | 'running' | 'completed' | 'error';
export type PromptMode = 'steer' | 'follow_up';
export type DeliveryMode = 'prompt' | PromptMode;

export interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  result?: string;
  durationMs?: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'aborted' | 'error';
  deliveryMode?: DeliveryMode;
  toolCalls?: ToolCallRecord[];
  createdAt?: string;
}

export interface QueuedPrompt {
  id: string;
  mode: PromptMode;
  content: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  status: SessionStatus;
  updatedAt: string;
}

export interface SessionDetail extends SessionSummary {
  fencingToken: number;
  messages: Message[];
  queue: QueuedPrompt[];
}

export interface SendPromptRequest {
  content: string;
  mode?: PromptMode;
}

/**
 * 极简 3 事件模型：结构变更直接推完整 session 快照，高频打字推 delta，避免前端写几十行 reducer
 */
export type AgentEvent =
  | { type: 'session'; session: SessionDetail }
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'error'; sessionId: string; message: string };
