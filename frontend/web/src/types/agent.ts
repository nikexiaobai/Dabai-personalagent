/* Contract mirrored from backend/src/types/index.ts & docs/SPEC.md */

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
  content?: string;
}

export type ToolTier = 'auto' | 'confirm';

export interface HealthResponse {
  ok: boolean;
  model?: string;
  modelConfigured: boolean;
  workspaceDir: string;
}

export interface MemoryResponse {
  content: string;
  skills: SkillSummary[];
}

export type SseEvent =
  | { type: 'delta'; data: { text: string } }
  | { type: 'thinking'; data: { text: string; stepLabel?: string } }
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
  | { type: 'done'; data: { sessionId: string; steps: number; traceId?: string } }
  | { type: 'error'; data: { message: string; traceId?: string } };

/* Frontend Rich UI Runtime Models */

export interface AttachmentItem {
  id: string;
  name: string;
  size: number;
  kind: 'text' | 'image' | 'file';
  previewText?: string;
  previewUrl?: string;
}

export type ToolRunStatus =
  | 'running'
  | 'waiting_confirm'
  | 'success'
  | 'rejected'
  | 'error';

export interface ConfirmRequestState {
  id: string;
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs: number;
  requestedAt: number;
  decision?: 'approved' | 'rejected' | 'timeout';
  submitting?: boolean;
}

export interface ToolRunRecord {
  callId: string;
  tool: string;
  tier: ToolTier;
  args: Record<string, unknown>;
  status: ToolRunStatus;
  startedAt: number;
  finishedAt?: number;
  output?: string;
  confirm?: ConfirmRequestState;
}

export interface ThinkingTrace {
  lines: string[];
  startedAt: number;
  finishedAt?: number;
  isStreaming: boolean;
}

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  attachments?: AttachmentItem[];
  thinking?: ThinkingTrace;
  toolRuns?: ToolRunRecord[];
  steps?: number;
  isStreaming?: boolean;
  errorMessage?: string;
}

export interface ApiSettings {
  baseUrl: string;
}

export type ActiveWorkspaceView = 'chat' | 'memory' | 'skills';

export type ChatLayoutMode = 'default' | 'wide' | 'fill';

export interface SlashCommand {
  id: string;
  command: string;
  title: string;
  description: string;
  template: string;
}
