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
  action?: PendingAction;
}

export interface Session {
  id: string;
  title: string;
  messages: Message[];
}
