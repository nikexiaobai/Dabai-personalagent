import type {
  AgentEvent,
  AgentProfile,
  ApprovalRequest,
  CreateTaskRequest,
  GlobalEvent,
  McpServerConfigView,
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
  UpsertMcpServerRequest,
  UpsertMemoryRequest,
  WechatBotStatus,
} from '@dabai/shared';

const OWNER_TOKEN_KEY = 'dabai.owner.token';

export class UnauthorizedError extends Error {
  constructor(message = '需要访问令牌（OWNER_TOKEN）') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

function bootstrapTokenFromUrl(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('token')?.trim();
  if (urlToken) {
    localStorage.setItem(OWNER_TOKEN_KEY, urlToken);
    params.delete('token');
    const qs = params.toString();
    const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);
  }
}

bootstrapTokenFromUrl();

export function getOwnerToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(OWNER_TOKEN_KEY)?.trim() || '';
}

export function setOwnerToken(token: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = token.trim();
  if (trimmed) localStorage.setItem(OWNER_TOKEN_KEY, trimmed);
  else localStorage.removeItem(OWNER_TOKEN_KEY);
}

function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const token = getOwnerToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return headers;
}

function withSseToken(path: string): string {
  const token = getOwnerToken();
  if (!token) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}token=${encodeURIComponent(token)}`;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: authHeaders(init?.headers) });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    const msg = err.error || `请求失败 (${res.status})`;
    if (res.status === 401) throw new UnauthorizedError(msg);
    throw new Error(msg);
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

export const updateAgent = async (id: string, body: Partial<UpsertAgentRequest>): Promise<AgentProfile> =>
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
  await fetch(`/api/agents/${encodeURIComponent(id)}/read`, { method: 'POST', headers: authHeaders() });
};

export function subscribeGlobalEvents(onEvent: (ev: GlobalEvent) => void): () => void {
  const es = new EventSource(withSseToken('/api/events'));
  const handle = (e: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(e.data) as GlobalEvent);
    } catch {
      // ignore
    }
  };
  const types: GlobalEvent['type'][] = [
    'agent_notification',
    'approval_requested',
    'agents_changed',
    'tasks_changed',
    'screen_lease_changed',
    'wechat_status_changed',
  ];
  types.forEach((t) => es.addEventListener(t, handle as EventListener));
  return () => {
    types.forEach((t) => es.removeEventListener(t, handle as EventListener));
    es.close();
  };
}

// ==================== 系统与记忆 ====================

export const getSystemHealth = (): Promise<SystemHealth> => jsonFetch<SystemHealth>('/api/health');

// ==================== 待办任务 ====================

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

export const listChannels = async (): Promise<NotificationChannelInfo[]> =>
  (await jsonFetch<{ channels: NotificationChannelInfo[] }>('/api/channels')).channels;

export const testChannel = (id: NotificationChannelId): Promise<{ result: NotificationDispatchResult }> =>
  jsonFetch(`/api/channels/${encodeURIComponent(id)}/test`, { method: 'POST' });

export const listMcpServers = (): Promise<{
  servers: McpServerStatus[];
  configs: McpServerConfigView[];
}> => jsonFetch('/api/mcp/servers');

export const upsertMcpServer = (
  body: UpsertMcpServerRequest,
): Promise<{
  config: McpServerConfigView;
  configs: McpServerConfigView[];
  servers: McpServerStatus[];
  serverStatus: McpServerStatus | null;
  toolCount: number;
}> =>
  jsonFetch('/api/mcp/servers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const toggleMcpServer = (
  id: string,
  enabled: boolean,
): Promise<{
  config: McpServerConfigView;
  configs: McpServerConfigView[];
  servers: McpServerStatus[];
  toolCount: number;
}> =>
  jsonFetch(`/api/mcp/servers/${encodeURIComponent(id)}/toggle`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });

export const deleteMcpServer = (
  id: string,
): Promise<{
  removed: boolean;
  configs: McpServerConfigView[];
  servers: McpServerStatus[];
  toolCount: number;
}> => jsonFetch(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const reloadMcpServers = (): Promise<{
  servers: McpServerStatus[];
  configs: McpServerConfigView[];
  toolCount: number;
}> => jsonFetch('/api/mcp/reload', { method: 'POST' });

export const listMemories = async (params?: { scope?: MemoryScope; q?: string }): Promise<MemoryMeta[]> => {
  const sp = new URLSearchParams();
  if (params?.scope) sp.set('scope', params.scope);
  if (params?.q?.trim()) sp.set('q', params.q.trim());
  const qs = sp.toString();
  return (await jsonFetch<{ memories: MemoryMeta[] }>(`/api/memories${qs ? `?${qs}` : ''}`)).memories;
};

export const governMemories = async (): Promise<MemoryGovernanceResult> =>
  (await jsonFetch<{ result: MemoryGovernanceResult }>('/api/memories/govern', { method: 'POST' })).result;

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

// ==================== 会话（Sessions） ====================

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
  await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: authHeaders() });
};

export const sendPrompt = (id: string, body: SendPromptRequest) =>
  jsonFetch(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), ...body }),
  });

export const abortSession = async (id: string): Promise<void> => {
  await fetch(`/api/sessions/${encodeURIComponent(id)}/abort`, { method: 'POST', headers: authHeaders() });
};

export const resolveApproval = (
  id: string,
  body: ResolveApprovalRequest,
): Promise<{ approval: ApprovalRequest; resumed: boolean }> =>
  jsonFetch(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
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
  (
    await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model', {
      method: 'DELETE',
    })
  ).settings;

export const testModelSettings = async (
  body: UpdateModelSettingsRequest,
): Promise<ModelConnectionTestResult> => {
  const res = await fetch('/api/settings/model/test', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (res.status === 401) {
    throw new UnauthorizedError('访问令牌无效或未配置，请重新输入');
  }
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

export function subscribeSession(id: string, onEvent: (ev: AgentEvent) => void): () => void {
  const es = new EventSource(withSseToken(`/api/sessions/${encodeURIComponent(id)}/events`));
  const handle = (e: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(e.data) as AgentEvent);
    } catch {
      // ignore
    }
  };
  const types: AgentEvent['type'][] = ['session', 'delta', 'error'];
  types.forEach((t) => es.addEventListener(t, handle as EventListener));
  return () => {
    types.forEach((t) => es.removeEventListener(t, handle as EventListener));
    es.close();
  };
}
