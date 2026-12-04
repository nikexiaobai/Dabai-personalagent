import type { PromptDeliveryMode, SessionStatus, ToolExecutionRecord } from './agent.ts';

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface StreamChatRequest {
  sessionId?: string;
  messages: ChatMessage[];
}

export interface StreamDeltaEvent {
  text: string;
}

export interface StreamDoneEvent {
  finishReason: string;
  mode: 'llm' | 'mock';
}

export interface StreamErrorEvent {
  message: string;
}

export interface PendingAction {
  id: string;
  description: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'aborted' | 'error';
  deliveryMode?: PromptDeliveryMode;
  toolCalls?: ToolExecutionRecord[];
  action?: PendingAction;
  createdAt?: string;
}

export interface Session {
  id: string;
  title: string;
  status: SessionStatus;
  messages: Message[];
  updatedAt?: string;
}
