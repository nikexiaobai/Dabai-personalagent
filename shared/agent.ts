import type { Message } from './chat.ts';

export type SessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'frozen'
  | 'completed'
  | 'error';

export type PromptDeliveryMode = 'prompt' | 'steer' | 'follow_up';

export type ToolRiskTier = 'L0' | 'L1' | 'L2' | 'L3';

export interface ToolExecutionRecord {
  id: string;
  name: string;
  riskTier: ToolRiskTier;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  result?: string;
  durationMs?: number;
}

export interface CheckpointRecord {
  id: string;
  sessionId: string;
  runId: string;
  step: number;
  state: SessionStatus;
  fencingToken: number;
  digest: string;
  summary: string;
  createdAt: string;
}

export interface QueuedPrompt {
  id: string;
  mode: 'steer' | 'follow_up';
  content: string;
  createdAt: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  status: SessionStatus;
  updatedAt: string;
}

export interface SessionDetail {
  id: string;
  title: string;
  status: SessionStatus;
  fencingToken: number;
  messages: Message[];
  checkpoints: CheckpointRecord[];
  queue: QueuedPrompt[];
  updatedAt: string;
}

export interface CreateSessionRequest {
  title?: string;
}

export interface SendPromptRequest {
  content: string;
  mode?: 'steer' | 'follow_up';
}

export interface SendPromptResponse {
  accepted: boolean;
  delivery: PromptDeliveryMode;
  sessionId: string;
  runId?: string;
  queuedId?: string;
}

export type AgentEvent =
  | { type: 'snapshot'; session: SessionDetail }
  | { type: 'agent_start'; sessionId: string; runId: string; fencingToken: number }
  | { type: 'turn_start'; sessionId: string; runId: string; turn: number }
  | { type: 'message_created'; sessionId: string; message: Message }
  | { type: 'message_delta'; sessionId: string; messageId: string; text: string }
  | { type: 'message_end'; sessionId: string; message: Message }
  | { type: 'tool_start'; sessionId: string; messageId: string; tool: ToolExecutionRecord }
  | { type: 'tool_end'; sessionId: string; messageId: string; tool: ToolExecutionRecord }
  | { type: 'queue_updated'; sessionId: string; queue: QueuedPrompt[] }
  | { type: 'checkpoint'; sessionId: string; checkpoint: CheckpointRecord }
  | {
      type: 'agent_end';
      sessionId: string;
      runId: string;
      status: SessionStatus;
      finishReason?: string;
    }
  | { type: 'error'; sessionId: string; message: string };
