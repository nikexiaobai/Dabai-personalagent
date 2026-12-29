export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
  createdAt: string;
}

export interface SessionMeta {
  type: 'meta';
  id: string;
  title: string;
  createdAt: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
}

export type ToolTier = 'auto' | 'confirm';

export interface ToolSpec {
  name: string;
  description: string;
  tier: ToolTier;
  parameters: Record<string, unknown>;
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
}

export type SseEvent =
  | { type: 'delta'; data: { text: string } }
  | {
      type: 'tool_start';
      data: { callId: string; tool: string; args: Record<string, unknown> };
    }
  | {
      type: 'confirm_request';
      data: {
        id: string;
        callId: string;
        tool: string;
        args: Record<string, unknown>;
        timeoutMs: number;
      };
    }
  | {
      type: 'tool_result';
      data: { callId: string; tool: string; ok: boolean; output: string };
    }
  | {
      type: 'done';
      data: { sessionId: string; steps: number; traceId: string };
    }
  | { type: 'error'; data: { message: string; traceId?: string } };
