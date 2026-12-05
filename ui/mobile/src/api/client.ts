import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import EventSource from 'react-native-sse';
import type {
  AgentEvent,
  AgentProfile,
  ApprovalRequest,
  CreateTaskRequest,
  GlobalEvent,
  McpServerStatus,
  MemoryDetail,
  MemoryGovernanceResult,
  MemoryMeta,
  MemoryScope,
  ModelConnectionTestResult,
  ModelSettingsView,
  NotificationChannelId,
  NotificationChannelInfo,
  NotificationDispatchResult,
  ResolveApprovalRequest,
  ScreenLeaseState,
  SendPromptRequest,
  SessionSummary,
  SystemHealth,
  TaskItem,
  UpdateModelSettingsRequest,
  UpdateTaskRequest,
  UpsertAgentRequest,
  UpsertMemoryRequest,
  WechatBotStatus,
} from '@dabai/shared';

const STORAGE_URL_KEY = 'dabai.brain.url';
const STORAGE_TOKEN_KEY = 'dabai.brain.token';

let currentBaseUrl = detectDefaultBrainUrl();
let currentOwnerToken = '';

/**
 * 真机跑 Expo Go 时，自动从 hostUri 提取电脑局域网 IP，免去首启手动输入 IP
 */
export function detectDefaultBrainUrl(): string {
  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants as unknown as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
      .manifest2?.extra?.expoClient?.hostUri;

  if (hostUri) {
    const host = hostUri.split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return `http://${host}:8787`;
    }
  }
  return 'http://10.0.2.2:8787';
}

export async function loadConnectionConfig(): Promise<{ baseUrl: string; token: string }> {
  const [savedUrl, savedToken] = await Promise.all([
    AsyncStorage.getItem(STORAGE_URL_KEY),
    AsyncStorage.getItem(STORAGE_TOKEN_KEY),
  ]);
  currentBaseUrl = (savedUrl?.trim() || detectDefaultBrainUrl()).replace(/\/+$/, '');
  currentOwnerToken = savedToken?.trim() || '';
  return { baseUrl: currentBaseUrl, token: currentOwnerToken };
}

export async function saveConnectionConfig(baseUrl: string, token: string): Promise<void> {
  currentBaseUrl = (baseUrl.trim() || detectDefaultBrainUrl()).replace(/\/+$/, '');
  currentOwnerToken = token.trim();
  await Promise.all([
    AsyncStorage.setItem(STORAGE_URL_KEY, currentBaseUrl),
    AsyncStorage.setItem(STORAGE_TOKEN_KEY, currentOwnerToken),
  ]);
}

export function getConnectionConfig() {
  return { baseUrl: currentBaseUrl, token: currentOwnerToken };
}

function makeRequestId(): string {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (currentOwnerToken) headers.Authorization = `Bearer ${currentOwnerToken}`;
  return headers;
}

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${currentBaseUrl}${path}`, {
    ...init,
    headers: authHeaders(init?.headers as Record<string, string> | undefined),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
}

// ==================== 角色（Agents） ====================

export const listAgents = async (): Promise<AgentProfile[]> =>
  (await jsonFetch<{ agents: AgentProfile[] }>('/api/agents')).agents;

export const createAgent = async (body: UpsertAgentRequest): Promise<AgentProfile> =>
  (
    await jsonFetch<{ agent: AgentProfile }>('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).agent;

export const updateAgent = async (
  id: string,
  body: Partial<UpsertAgentRequest>,
): Promise<AgentProfile> =>
  (
    await jsonFetch<{ agent: AgentProfile }>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).agent;

export const deleteAgent = async (id: string): Promise<void> => {
  await jsonFetch(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

export const triggerAgent = async (id: string): Promise<void> => {
  await jsonFetch(`/api/agents/${encodeURIComponent(id)}/trigger`, { method: 'POST' });
};

export const markAgentRead = async (id: string): Promise<void> => {
  await fetch(`${currentBaseUrl}/api/agents/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    headers: authHeaders(),
  });
};

// ==================== 会话与审批（Sessions & Approvals） ====================

export const resolveApproval = (
  id: string,
  body: ResolveApprovalRequest,
): Promise<{ approval: ApprovalRequest; resumed: boolean }> =>
  jsonFetch(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const listSessions = async (): Promise<SessionSummary[]> =>
  (await jsonFetch<{ sessions: SessionSummary[] }>('/api/sessions')).sessions;

export const createSession = async (title?: string): Promise<SessionSummary> =>
  (
    await jsonFetch<{ session: SessionSummary }>('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    })
  ).session;

export const deleteSession = async (id: string): Promise<void> => {
  await fetch(`${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
};

export const sendPrompt = (id: string, body: SendPromptRequest) =>
  jsonFetch(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: makeRequestId(), ...body }),
  });

export const abortSession = async (id: string): Promise<void> => {
  await fetch(`${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}/abort`, {
    method: 'POST',
    headers: authHeaders(),
  });
};

// ==================== 待办与后台任务（Tasks） ====================

export const listTasks = async (): Promise<TaskItem[]> =>
  (await jsonFetch<{ tasks: TaskItem[] }>('/api/tasks')).tasks;

export const createTask = async (body: CreateTaskRequest): Promise<TaskItem> =>
  (
    await jsonFetch<{ task: TaskItem }>('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).task;

export const updateTask = async (id: string, body: UpdateTaskRequest): Promise<TaskItem> =>
  (
    await jsonFetch<{ task: TaskItem }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).task;

export const dispatchTask = async (id: string): Promise<TaskItem> =>
  (
    await jsonFetch<{ task: TaskItem }>(`/api/tasks/${encodeURIComponent(id)}/dispatch`, {
      method: 'POST',
    })
  ).task;

export const stopTask = async (id: string): Promise<TaskItem> =>
  (
    await jsonFetch<{ task: TaskItem }>(`/api/tasks/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    })
  ).task;

export const deleteTask = async (id: string): Promise<void> => {
  await jsonFetch(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

export const clearCompletedTasks = async (): Promise<number> =>
  (await jsonFetch<{ cleared: number }>('/api/tasks/clear-completed', { method: 'POST' })).cleared;

// ==================== 长期记忆（Memories） ====================

export const listMemories = async (params?: { scope?: MemoryScope; q?: string }): Promise<MemoryMeta[]> => {
  const qsParts: string[] = [];
  if (params?.scope) qsParts.push(`scope=${encodeURIComponent(params.scope)}`);
  if (params?.q?.trim()) qsParts.push(`q=${encodeURIComponent(params.q.trim())}`);
  const qs = qsParts.length ? `?${qsParts.join('&')}` : '';
  return (await jsonFetch<{ memories: MemoryMeta[] }>(`/api/memories${qs}`)).memories;
};

export const getMemoryDetail = (uri: string): Promise<MemoryDetail> =>
  jsonFetch<MemoryDetail>(`/api/memories/detail?uri=${encodeURIComponent(uri)}`);

export const saveMemory = async (body: UpsertMemoryRequest): Promise<MemoryMeta> =>
  (
    await jsonFetch<{ memory: MemoryMeta }>('/api/memories', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).memory;

export const deleteMemory = async (uri: string): Promise<void> => {
  await jsonFetch(`/api/memories?uri=${encodeURIComponent(uri)}`, { method: 'DELETE' });
};

export const governMemories = async (): Promise<MemoryGovernanceResult> =>
  (await jsonFetch<{ result: MemoryGovernanceResult }>('/api/memories/govern', { method: 'POST' })).result;

// ==================== 系统、屏幕租约、模型热配置与外推 ====================

export const getSystemHealth = (): Promise<SystemHealth> => jsonFetch<SystemHealth>('/api/health');

export const getScreenLease = async (): Promise<ScreenLeaseState> =>
  (await jsonFetch<{ lease: ScreenLeaseState }>('/api/screen-lease')).lease;

export const preemptScreenLease = async (reason?: string): Promise<ScreenLeaseState> =>
  (
    await jsonFetch<{ lease: ScreenLeaseState }>('/api/screen-lease/preempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reason ? { reason } : {}),
    })
  ).lease;

export const resumeScreenLease = async (
  sessionId?: string,
): Promise<{ resumed: boolean; sessionId: string | null; lease: ScreenLeaseState }> =>
  jsonFetch('/api/screen-lease/resume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sessionId ? { sessionId } : {}),
  });

export const getModelSettings = async (): Promise<ModelSettingsView> =>
  (await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model')).settings;

export const updateModelSettings = async (
  body: UpdateModelSettingsRequest,
): Promise<ModelSettingsView> =>
  (
    await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).settings;

export const resetModelSettings = async (): Promise<ModelSettingsView> =>
  (await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model', { method: 'DELETE' })).settings;

export const testModelSettings = async (
  body: UpdateModelSettingsRequest,
): Promise<ModelConnectionTestResult> => {
  const res = await fetch(`${currentBaseUrl}/api/settings/model/test`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    result?: ModelConnectionTestResult;
    error?: string;
  };
  if (data.result) return data.result;
  return {
    ok: false,
    model: body.model || '',
    baseUrl: body.baseUrl || '',
    latencyMs: 0,
    error: data.error || `请求失败 (${res.status})`,
  };
};

export const listChannels = async (): Promise<NotificationChannelInfo[]> =>
  (await jsonFetch<{ channels: NotificationChannelInfo[] }>('/api/channels')).channels;

export const testChannel = (id: NotificationChannelId): Promise<{ result: NotificationDispatchResult }> =>
  jsonFetch(`/api/channels/${encodeURIComponent(id)}/test`, { method: 'POST' });

export const reloadMcpServers = (): Promise<{ servers: McpServerStatus[]; toolCount: number }> =>
  jsonFetch('/api/mcp/reload', { method: 'POST' });

// ==================== 个人微信 Bot（iLink / ClawBot） ====================

export const getWechatStatus = async (): Promise<WechatBotStatus> =>
  (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/status')).status;

export const startWechatLogin = async (): Promise<WechatBotStatus> =>
  (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/login/start', { method: 'POST' })).status;

export const submitWechatVerifyCode = async (code: string): Promise<WechatBotStatus> =>
  (
    await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/login/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
  ).status;

export const cancelWechatLogin = async (): Promise<WechatBotStatus> =>
  (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/login/cancel', { method: 'POST' })).status;

export const reconnectWechat = async (): Promise<WechatBotStatus> =>
  (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/reconnect', { method: 'POST' })).status;

export const logoutWechat = async (): Promise<WechatBotStatus> =>
  (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/logout', { method: 'POST' })).status;

export const testWechatPush = async (): Promise<{ ok: boolean; status: WechatBotStatus }> =>
  jsonFetch('/api/wechat/test', { method: 'POST' });

// ==================== SSE 事件流 ====================

type CustomEvents = 'session' | 'delta' | 'error' | 'ping';

export function subscribeSession(
  id: string,
  onEvent: (ev: AgentEvent) => void,
  onDisconnect?: (msg: string) => void,
): () => void {
  const tokenQuery = currentOwnerToken ? `?token=${encodeURIComponent(currentOwnerToken)}` : '';
  const url = `${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}/events${tokenQuery}`;

  const es = new EventSource<CustomEvents>(url, {
    headers: authHeaders(),
    pollingInterval: 3000,
  });

  const handle = (e: { data?: string | null }) => {
    if (!e.data) return;
    try {
      onEvent(JSON.parse(e.data) as AgentEvent);
    } catch {
      // ignore malformed frame
    }
  };

  es.addEventListener('session', handle);
  es.addEventListener('delta', handle);
  es.addEventListener('error', (e) => {
    const data = (e as { data?: string | null }).data;
    if (data) {
      handle({ data });
    } else {
      onDisconnect?.(`连接中断，正在尝试重连 ${currentBaseUrl}`);
    }
  });

  return () => {
    es.removeAllEventListeners();
    es.close();
  };
}

type GlobalSseEvents =
  | 'agent_notification'
  | 'approval_requested'
  | 'agents_changed'
  | 'tasks_changed'
  | 'screen_lease_changed'
  | 'wechat_status_changed'
  | 'ping';

export function subscribeGlobalEvents(onEvent: (ev: GlobalEvent) => void): () => void {
  const tokenQuery = currentOwnerToken ? `?token=${encodeURIComponent(currentOwnerToken)}` : '';
  const url = `${currentBaseUrl}/api/events${tokenQuery}`;

  const es = new EventSource<GlobalSseEvents>(url, {
    headers: authHeaders(),
    pollingInterval: 5000,
  });

  const handle = (e: { data?: string | null }) => {
    if (!e.data) return;
    try {
      onEvent(JSON.parse(e.data) as GlobalEvent);
    } catch {
      // ignore malformed frame
    }
  };

  es.addEventListener('agent_notification', handle);
  es.addEventListener('approval_requested', handle);
  es.addEventListener('agents_changed', handle);
  es.addEventListener('tasks_changed', handle);
  es.addEventListener('screen_lease_changed', handle);
  es.addEventListener('wechat_status_changed', handle);

  return () => {
    es.removeAllEventListeners();
    es.close();
  };
}
