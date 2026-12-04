export type SessionStatus = 'idle' | 'running' | 'completed' | 'error';
export type PromptMode = 'steer' | 'follow_up';
export type DeliveryMode = 'prompt' | PromptMode;
export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3';
export type MemoryScene = 'profile' | 'project' | 'intention';
export type MemoryTier = 'L0' | 'L1' | 'L2';
export type SandboxProviderType = 'e2b' | 'docker' | 'off';

export interface ToolCallRecord {
  id: string;
  name: string;
  riskTier?: RiskTier;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  result?: string;
  durationMs?: number;
}

export interface Message {
  id: string;
  parentId?: string | null;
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
  sandboxId?: string | null;
  messages: Message[];
  queue: QueuedPrompt[];
}

export interface SendPromptRequest {
  requestId?: string;
  content: string;
  mode?: PromptMode;
}

export interface MemoryMeta {
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  version: number;
  expiresAt?: string | null;
  hitCount: number;
  updatedAt: string;
}

export interface SandboxExecResult {
  sandboxId: string;
  provider: Exclude<SandboxProviderType, 'off'>;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

/**
 * 极简 3 事件模型：结构变更直接推完整 session 快照，高频打字推 delta
 */
export type AgentEvent =
  | { type: 'session'; session: SessionDetail }
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'error'; sessionId: string; message: string };
