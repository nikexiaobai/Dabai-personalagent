export type SessionStatus = 'idle' | 'running' | 'completed' | 'error';
export type PromptMode = 'steer' | 'follow_up';
export type DeliveryMode = 'prompt' | PromptMode | 'scheduled';
export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3';
export type MemoryScene = 'profile' | 'project' | 'intention';
export type MemoryTier = 'L0' | 'L1' | 'L2';
export type SandboxProviderType = 'e2b' | 'docker' | 'off';
export type ScheduleRepeat = 'daily' | 'weekdays' | 'interval';

export interface AgentSchedule {
  enabled: boolean;
  repeat: ScheduleRepeat;
  /** 本地时间 HH:mm（daily / weekdays 生效，如 "09:00"） */
  time: string;
  /** 间隔分钟数（interval 生效，如 30） */
  intervalMinutes?: number;
  /** 到点时自动触发给该角色执行的指令 */
  prompt: string;
  lastTriggeredAt?: string | null;
}

export interface AgentProfile {
  id: string;
  name: string;
  tagline: string;
  /** 'dabai' 表示使用主头像 /avatar.jpg，其余为 emoji 如 '⏰' */
  avatar: string;
  systemPrompt: string;
  /** 空数组表示默认允许全部工具 */
  allowedTools: string[];
  schedule: AgentSchedule | null;
  /** 专项角色绑定的专属持续会话 ID（主力大白为 null，支持多对话） */
  sessionId: string | null;
  unreadCount: number;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertAgentRequest {
  name: string;
  tagline?: string;
  avatar?: string;
  systemPrompt: string;
  allowedTools?: string[];
  schedule?: AgentSchedule | null;
}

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
  agentId: string;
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

export interface MemoryDetail {
  meta: MemoryMeta;
  content: string;
}

export interface UpsertMemoryRequest {
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
  expiresAt?: string | null;
}

export interface SystemToolInfo {
  name: string;
  riskTier: RiskTier;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface SystemHealth {
  ok: boolean;
  service: string;
  runtime: string;
  mode: 'llm' | 'mock';
  model: string;
  toolModel: string;
  sandbox: SandboxProviderType;
  agents: number;
  memories: number;
  tools: SystemToolInfo[];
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
  | { type: 'agents_changed' };
