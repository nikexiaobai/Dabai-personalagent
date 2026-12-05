export type SessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'waiting_screen_lease'
  | 'completed'
  | 'error';
export type AttachmentKind = 'image' | 'pdf' | 'spreadsheet' | 'document';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type PromptMode = 'steer' | 'follow_up';
export type DeliveryMode = 'prompt' | PromptMode | 'scheduled';
export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3';
export type MemoryScene = 'profile' | 'project' | 'intention';
export type MemoryTier = 'L0' | 'L1' | 'L2';
/** 'global' 为全局共享记忆；'agent:<id>' 为指定专项助手私有记忆 */
export type MemoryScope = 'global' | `agent:${string}`;

const AGENT_SCOPE_RE = /^agent:[a-zA-Z0-9_-]{1,64}$/;

export function isValidMemoryScope(scope: unknown): scope is MemoryScope {
  return scope === 'global' || (typeof scope === 'string' && AGENT_SCOPE_RE.test(scope));
}
export type SandboxProviderType = 'e2b' | 'docker' | 'off';
export type ScheduleRepeat = 'daily' | 'weekdays' | 'interval';

export type AgentAvatarPresetId =
  | 'assistant-amber'
  | 'assistant-lavender'
  | 'assistant-sky'
  | 'assistant-mint'
  | 'assistant-rose'
  | 'assistant-peach'
  | 'assistant-teal'
  | 'assistant-stone';

export type AgentAvatarMood =
  | 'cheerful'
  | 'calm'
  | 'glasses'
  | 'sprout'
  | 'gentle'
  | 'wink'
  | 'headset'
  | 'focused';

export interface AgentAvatarPreset {
  id: AgentAvatarPresetId;
  label: string;
  bgFrom: string;
  bgTo: string;
  body: string;
  accent: string;
  cheek: string;
  mood: AgentAvatarMood;
}

export const DEFAULT_AGENT_AVATAR: AgentAvatarPresetId = 'assistant-amber';

export const DABAI_BUILTIN_AVATARS = [
  { id: 'dabai', label: '圣诞大白' },
  { id: 'dabai-classic', label: '经典大白（初版）' },
  { id: 'dabai-stare', label: '盯盯大白' },
] as const;

export const AGENT_AVATAR_PRESETS: readonly AgentAvatarPreset[] = [
  {
    id: 'assistant-amber',
    label: '晨光助手',
    bgFrom: '#FEF3C7',
    bgTo: '#FDE68A',
    body: '#FFFDF7',
    accent: '#D97706',
    cheek: '#FCA5A5',
    mood: 'cheerful',
  },
  {
    id: 'assistant-lavender',
    label: '星雾助手',
    bgFrom: '#EDE9FE',
    bgTo: '#DDD6FE',
    body: '#FCFBFF',
    accent: '#7C3AED',
    cheek: '#F9A8D4',
    mood: 'calm',
  },
  {
    id: 'assistant-sky',
    label: '晴空助手',
    bgFrom: '#E0F2FE',
    bgTo: '#BAE6FD',
    body: '#F8FCFF',
    accent: '#0284C7',
    cheek: '#FDA4AF',
    mood: 'glasses',
  },
  {
    id: 'assistant-mint',
    label: '薄荷助手',
    bgFrom: '#DCFCE7',
    bgTo: '#BBF7D0',
    body: '#F8FFF9',
    accent: '#059669',
    cheek: '#FDBA74',
    mood: 'sprout',
  },
  {
    id: 'assistant-rose',
    label: '樱花助手',
    bgFrom: '#FFE4E6',
    bgTo: '#FECDD3',
    body: '#FFF9FA',
    accent: '#E11D48',
    cheek: '#FB7185',
    mood: 'gentle',
  },
  {
    id: 'assistant-peach',
    label: '暖杏助手',
    bgFrom: '#FFEDD5',
    bgTo: '#FED7AA',
    body: '#FFFBF5',
    accent: '#EA580C',
    cheek: '#FCA5A5',
    mood: 'wink',
  },
  {
    id: 'assistant-teal',
    label: '青瓷助手',
    bgFrom: '#CCFBF1',
    bgTo: '#99F6E4',
    body: '#F7FFFD',
    accent: '#0D9488',
    cheek: '#FDBA74',
    mood: 'headset',
  },
  {
    id: 'assistant-stone',
    label: '岩灰助手',
    bgFrom: '#E7E5E4',
    bgTo: '#D6D3D1',
    body: '#292524',
    accent: '#F59E0B',
    cheek: '#78716C',
    mood: 'focused',
  },
] as const;

const LEGACY_AVATAR_MAP: Record<string, AgentAvatarPresetId> = {
  '⏰': 'assistant-amber',
  '📝': 'assistant-lavender',
  '💻': 'assistant-sky',
  '📰': 'assistant-teal',
  '📅': 'assistant-peach',
  '💡': 'assistant-amber',
  '📚': 'assistant-mint',
  '🎯': 'assistant-rose',
  '🤖': 'assistant-amber',
};

const PRESET_ID_SET = new Set<string>(AGENT_AVATAR_PRESETS.map((p) => p.id));
const DABAI_BUILTIN_ID_SET = new Set<string>(DABAI_BUILTIN_AVATARS.map((p) => p.id));

export function isCustomAvatarImage(avatar?: string | null): boolean {
  if (!avatar) return false;
  return (
    avatar.startsWith('data:image/') ||
    avatar.startsWith('http://') ||
    avatar.startsWith('https://') ||
    avatar.startsWith('/')
  );
}

export function normalizeAgentAvatar(avatar?: string | null): string {
  const raw = (avatar ?? '').trim();
  if (!raw) return DEFAULT_AGENT_AVATAR;
  if (DABAI_BUILTIN_ID_SET.has(raw) || PRESET_ID_SET.has(raw) || isCustomAvatarImage(raw)) return raw;
  return LEGACY_AVATAR_MAP[raw] ?? DEFAULT_AGENT_AVATAR;
}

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

export type NotificationChannelId = 'wechat' | 'feishu' | 'telegram' | 'ntfy' | 'webhook';

export interface NotificationChannelInfo {
  id: NotificationChannelId;
  name: string;
  configured: boolean;
  hint: string;
}

export interface NotificationDispatchResult {
  channelId: NotificationChannelId;
  ok: boolean;
  error?: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  tagline: string;
  /** 内置大白头像（dabai / dabai-classic / dabai-stare）；预设助手形象 ID；或自定义图片 URL / data:image */
  avatar: string;
  systemPrompt: string;
  /** 空数组表示默认允许全部工具 */
  allowedTools: string[];
  /** 定时触发或 L3 审批时同步推送的外部通知通道 */
  notifyChannels?: NotificationChannelId[];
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
  notifyChannels?: NotificationChannelId[];
  schedule?: AgentSchedule | null;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  riskTier?: RiskTier;
  args: Record<string, unknown>;
  status: 'running' | 'awaiting_approval' | 'success' | 'error' | 'rejected';
  result?: string;
  durationMs?: number;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  agentId: string;
  messageId: string;
  toolCallId: string;
  toolName: string;
  riskTier: RiskTier;
  args: Record<string, unknown>;
  argsHash: string;
  summary: string;
  status: ApprovalStatus;
  decisionNote?: string | null;
  expiresAt: string;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface ResolveApprovalRequest {
  decision: 'approve' | 'reject';
  note?: string;
}

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
  /** 图片类附件：压缩后的 data:image/... URL（用于前端缩略图展示与视觉透传） */
  dataUrl?: string;
  /** 文档/PDF/表格类附件：后端解析出的文本内容 */
  extractedText?: string;
  /** 简短附加信息（如 "3 页 PDF"、"42 行表格"） */
  meta?: string;
}

export interface PromptAttachmentInput {
  name: string;
  mimeType: string;
  /** 纯 base64 或 data:...;base64,... */
  base64: string;
  size?: number;
}

export interface ScreenLeaseState {
  active: boolean;
  holderSessionId: string | null;
  holderAgentName: string | null;
  pausedByHuman: boolean;
  pauseReason: string | null;
  acquiredAt: string | null;
  expiresAt: string | null;
  burnedScreenshots: number;
}

export interface Message {
  id: string;
  parentId?: string | null;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'aborted' | 'error';
  deliveryMode?: DeliveryMode;
  toolCalls?: ToolCallRecord[];
  attachments?: MessageAttachment[];
  createdAt?: string;
}

export interface QueuedPrompt {
  id: string;
  mode: PromptMode;
  content: string;
  attachments?: MessageAttachment[];
}

export interface SessionSummary {
  id: string;
  agentId: string;
  title: string;
  status: SessionStatus;
  /** true 表示该会话是由 Super-Agent Router 派发的独立后台 Worker 执行会话 */
  isWorker?: boolean;
  updatedAt: string;
}

export interface SessionDetail extends SessionSummary {
  fencingToken: number;
  sandboxId?: string | null;
  compactionSummary?: string | null;
  compactedUntilMsgId?: string | null;
  pendingApproval?: ApprovalRequest | null;
  screenLease?: ScreenLeaseState;
  messages: Message[];
  queue: QueuedPrompt[];
}

export interface SendPromptRequest {
  requestId?: string;
  content?: string;
  mode?: PromptMode;
  attachments?: PromptAttachmentInput[];
}

export interface MemoryMeta {
  uri: string;
  scope: MemoryScope;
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
  scope?: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
  expiresAt?: string | null;
}

export interface MemoryGovernanceResult {
  expiredRemoved: number;
  bulletsPruned: number;
  deduplicatedFiles: number;
}

export interface SystemToolInfo {
  name: string;
  title?: string;
  category?: string;
  riskTier: RiskTier;
  description: string;
  parameters?: Record<string, unknown>;
}

export type TaskStatus = 'todo' | 'working' | 'needs_human' | 'done' | 'failed';
export type TaskPriority = 'low' | 'medium' | 'high';
export type TaskKind = 'manual' | 'agent';
export type TaskTriggerSource = 'user_ui' | 'router_chat' | 'scheduled';

export interface TaskTimelineEntry {
  at: string;
  kind: 'created' | 'dispatched' | 'status_changed' | 'needs_human' | 'completed' | 'failed' | 'note';
  summary: string;
}

export interface TaskItem {
  id: string;
  title: string;
  /** Super-Agent 任务授权目标与执行边界（Mandate） */
  mandate?: string;
  notes?: string;
  kind: TaskKind;
  status: TaskStatus;
  priority: TaskPriority;
  triggerSource: TaskTriggerSource;
  dueAt?: string | null;
  /** 发起该任务的来源对话 ID（例如 Router 主对话） */
  sourceSessionId?: string | null;
  /** 后台独立 Worker 执行会话 ID（worker-<taskId>） */
  workerSessionId?: string | null;
  /** 负责执行的助手角色 ID（默认 dabai） */
  assigneeAgentId?: string | null;
  /** 当 status 为 needs_human 或 failed 时的具体原因 */
  attentionReason?: string | null;
  /** Worker 完成后自动回写的结构化交付摘要 */
  resultSummary?: string | null;
  /** 从创建、派发到执行交付的全链路时间线 */
  timeline: TaskTimelineEntry[];
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskRequest {
  title: string;
  mandate?: string;
  notes?: string;
  kind?: TaskKind;
  priority?: TaskPriority;
  triggerSource?: TaskTriggerSource;
  dueAt?: string | null;
  sourceSessionId?: string | null;
  assigneeAgentId?: string | null;
  /** true 时建单后立即拉起独立后台 Worker 异步执行 */
  dispatchNow?: boolean;
}

export interface UpdateTaskRequest {
  title?: string;
  mandate?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  assigneeAgentId?: string | null;
}

export const VALID_TASK_STATUSES: readonly TaskStatus[] = ['todo', 'working', 'needs_human', 'done', 'failed'];
export const VALID_TASK_PRIORITIES: readonly TaskPriority[] = ['low', 'medium', 'high'];
export const VALID_TASK_KINDS: readonly TaskKind[] = ['manual', 'agent'];

export const VALID_MEMORY_SCENES: readonly MemoryScene[] = ['profile', 'project', 'intention'];
export const VALID_MEMORY_TIERS: readonly MemoryTier[] = ['L0', 'L1', 'L2'];
export const VALID_SCHEDULE_REPEATS: readonly ScheduleRepeat[] = ['daily', 'weekdays', 'interval'];
export const VALID_PROMPT_MODES: readonly PromptMode[] = ['steer', 'follow_up'];
export const VALID_NOTIFICATION_CHANNELS: readonly NotificationChannelId[] = [
  'wechat',
  'feishu',
  'telegram',
  'ntfy',
  'webhook',
];

export type WechatConnectionState =
  | 'disconnected'
  | 'qr_ready'
  | 'scanned'
  | 'need_verifycode'
  | 'connected'
  | 'paused'
  | 'error';

export interface WechatBotStatus {
  state: WechatConnectionState;
  connected: boolean;
  botId: string | null;
  ownerUserIdMasked: string | null;
  baseUrl: string | null;
  /** 仅扫码登录阶段存在，本地离线生成的二维码 DataURL（PNG） */
  qrDataUrl?: string | null;
  qrUrl?: string | null;
  qrExpiresAt?: string | null;
  /** 配对码提示（仅 need_verifycode 态） */
  verifyCodePrompt?: string | null;
  message: string;
  lastError?: string | null;
  sessionId?: string | null;
  inboundCount: number;
  outboundCount: number;
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  connectedAt?: string | null;
}

export interface McpServerStatus {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  status: 'connected' | 'disabled' | 'error';
  toolCount: number;
  error?: string | null;
}

export interface McpKeyValueView {
  key: string;
  /** 敏感字段（Authorization / Token / Key / Secret / Cookie）仅返回脱敏掩码 */
  value: string;
  secret: boolean;
}

export interface McpServerConfigView {
  id: string;
  name: string;
  enabled: boolean;
  transport: 'stdio' | 'http';
  url?: string;
  headers: McpKeyValueView[];
  command?: string;
  args: string[];
  env: McpKeyValueView[];
  defaultRiskTier: RiskTier;
  readOnlyTools: string[];
  approvalTools: string[];
  disabledTools: string[];
  timeoutMs?: number;
}

export interface UpsertMcpServerRequest {
  id: string;
  name: string;
  enabled?: boolean;
  transport: 'stdio' | 'http';
  url?: string;
  /** 若某敏感 Header 传空字符串或保留脱敏掩码且编辑已有服务，则沿用本地已保存密钥 */
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  /** 若某敏感 Env 传空字符串或保留脱敏掩码且编辑已有服务，则沿用本地已保存密钥 */
  env?: Record<string, string>;
  defaultRiskTier?: RiskTier;
  readOnlyTools?: string[];
  approvalTools?: string[];
  disabledTools?: string[];
  timeoutMs?: number;
}

export interface ModelSettingsView {
  baseUrl: string;
  model: string;
  toolModel: string;
  hasApiKey: boolean;
  /** 仅返回脱敏掩码（如 sk-••••9a2f），严禁向前端回传明文密钥 */
  apiKeyMasked: string;
  source: 'custom' | 'env';
  updatedAt?: string | null;
}

export interface UpdateModelSettingsRequest {
  baseUrl?: string;
  model?: string;
  toolModel?: string;
  /** 不传或留空表示沿用已有 API Key；传新值则覆盖保存 */
  apiKey?: string;
  /** 设为 true 时清空已保存的自定义 API Key（回退 .env） */
  clearApiKey?: boolean;
}

export interface ModelConnectionTestResult {
  ok: boolean;
  model: string;
  baseUrl: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface SystemHealth {
  ok: boolean;
  service: string;
  runtime: string;
  authRequired?: boolean;
  mode: 'llm' | 'mock';
  model: string;
  toolModel: string;
  sandbox: SandboxProviderType;
  agents: number;
  memories: number;
  tasks?: number;
  tools: SystemToolInfo[];
  channels?: NotificationChannelInfo[];
  mcpServers?: McpServerStatus[];
  screenLease?: ScreenLeaseState;
  wechat?: WechatBotStatus;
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
