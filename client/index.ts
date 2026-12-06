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

/**
 * @dabai/client：ui/web 与 ui/mobile 共用的 brain HTTP/SSE 客户端。
 * 只依赖全局 fetch 与 @dabai/shared；地址、令牌、请求 ID 与 SSE 实现由各端注入。
 */

export class UnauthorizedError extends Error {
  constructor(message = '需要访问令牌（OWNER_TOKEN）') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export interface EventStreamHandlers {
  /** 收到带 data 的命名事件帧 */
  onData: (data: string) => void;
  /** 连接级错误（无 data 的 error 事件） */
  onConnectionError?: () => void;
}

export interface EventStreamOptions {
  /** 断线重连间隔（仅部分平台实现支持） */
  reconnectMs?: number;
}

export interface BrainClientPlatform {
  /** brain 根地址，网页端走 Vite 代理时为空字符串 */
  getBaseUrl: () => string;
  getToken: () => string;
  createRequestId: () => string;
  /** 打开 SSE 流并监听给定的命名事件，返回关闭函数 */
  openEventStream: (
    url: string,
    eventTypes: readonly string[],
    handlers: EventStreamHandlers,
    options?: EventStreamOptions,
  ) => () => void;
}

const SESSION_EVENT_TYPES: readonly AgentEvent['type'][] = ['session', 'delta', 'error'];
const GLOBAL_EVENT_TYPES: readonly GlobalEvent['type'][] = [
  'agent_notification',
  'approval_requested',
  'agents_changed',
  'tasks_changed',
  'screen_lease_changed',
  'wechat_status_changed',
];

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const enc = encodeURIComponent;

function buildQuery(params: Record<string, string | undefined>): string {
  const parts = Object.entries(params)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([k, v]) => `${enc(k)}=${enc(v)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

export function createBrainClient(platform: BrainClientPlatform) {
  const authHeaders = (extra?: Record<string, string>): Record<string, string> => {
    const headers: Record<string, string> = { ...extra };
    const token = platform.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  };

  const url = (path: string) => `${platform.getBaseUrl()}${path}`;

  async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url(path), {
      ...init,
      headers: authHeaders(init?.headers as Record<string, string> | undefined),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      const msg = err.error || `请求失败 (${res.status})`;
      if (res.status === 401) throw new UnauthorizedError(msg);
      throw new Error(msg);
    }
    return (await res.json()) as T;
  }

  const postJson = <T>(path: string, body: unknown, method = 'POST') =>
    jsonFetch<T>(path, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });

  /** 不关心返回体、也不因非 2xx 抛错的轻量调用（标记已读、删除、中止） */
  async function fireAndForget(path: string, method: string): Promise<void> {
    await fetch(url(path), { method, headers: authHeaders() });
  }

  function withSseToken(path: string): string {
    const token = platform.getToken();
    if (!token) return url(path);
    const sep = path.includes('?') ? '&' : '?';
    return url(`${path}${sep}token=${enc(token)}`);
  }

  function subscribe<E>(
    path: string,
    types: readonly string[],
    onEvent: (ev: E) => void,
    onConnectionError?: () => void,
    options?: EventStreamOptions,
  ): () => void {
    return platform.openEventStream(
      withSseToken(path),
      types,
      {
        onData: (data) => {
          try {
            onEvent(JSON.parse(data) as E);
          } catch {
            // 忽略格式异常的帧
          }
        },
        onConnectionError,
      },
      options,
    );
  }

  return {
    // ==================== 角色（Agents） ====================
    listAgents: async (): Promise<AgentProfile[]> =>
      (await jsonFetch<{ agents: AgentProfile[] }>('/api/agents')).agents,
    createAgent: async (body: UpsertAgentRequest): Promise<AgentProfile> =>
      (await postJson<{ agent: AgentProfile }>('/api/agents', body)).agent,
    updateAgent: async (id: string, body: Partial<UpsertAgentRequest>): Promise<AgentProfile> =>
      (await postJson<{ agent: AgentProfile }>(`/api/agents/${enc(id)}`, body, 'PUT')).agent,
    deleteAgent: async (id: string): Promise<void> => {
      await jsonFetch(`/api/agents/${enc(id)}`, { method: 'DELETE' });
    },
    triggerAgent: async (id: string): Promise<void> => {
      await jsonFetch(`/api/agents/${enc(id)}/trigger`, { method: 'POST' });
    },
    markAgentRead: (id: string): Promise<void> => fireAndForget(`/api/agents/${enc(id)}/read`, 'POST'),

    // ==================== 会话与审批 ====================
    listSessions: async (): Promise<SessionSummary[]> =>
      (await jsonFetch<{ sessions: SessionSummary[] }>('/api/sessions')).sessions,
    createSession: async (title?: string): Promise<SessionSummary> =>
      (await postJson<{ session: SessionSummary }>('/api/sessions', title ? { title } : {})).session,
    deleteSession: (id: string): Promise<void> => fireAndForget(`/api/sessions/${enc(id)}`, 'DELETE'),
    sendPrompt: (id: string, body: SendPromptRequest) =>
      postJson<unknown>(`/api/sessions/${enc(id)}/prompt`, { requestId: platform.createRequestId(), ...body }),
    abortSession: (id: string): Promise<void> => fireAndForget(`/api/sessions/${enc(id)}/abort`, 'POST'),
    resolveApproval: (id: string, body: ResolveApprovalRequest): Promise<{ approval: ApprovalRequest; resumed: boolean }> =>
      postJson(`/api/approvals/${enc(id)}/resolve`, body),

    // ==================== 待办任务 ====================
    listTasks: async (): Promise<TaskItem[]> => (await jsonFetch<{ tasks: TaskItem[] }>('/api/tasks')).tasks,
    createTask: async (body: CreateTaskRequest): Promise<TaskItem> =>
      (await postJson<{ task: TaskItem }>('/api/tasks', body)).task,
    updateTask: async (id: string, body: UpdateTaskRequest): Promise<TaskItem> =>
      (await postJson<{ task: TaskItem }>(`/api/tasks/${enc(id)}`, body, 'PATCH')).task,
    dispatchTask: async (id: string): Promise<TaskItem> =>
      (await jsonFetch<{ task: TaskItem }>(`/api/tasks/${enc(id)}/dispatch`, { method: 'POST' })).task,
    stopTask: async (id: string): Promise<TaskItem> =>
      (await jsonFetch<{ task: TaskItem }>(`/api/tasks/${enc(id)}/stop`, { method: 'POST' })).task,
    deleteTask: async (id: string): Promise<void> => {
      await jsonFetch(`/api/tasks/${enc(id)}`, { method: 'DELETE' });
    },
    clearCompletedTasks: async (): Promise<number> =>
      (await jsonFetch<{ cleared: number }>('/api/tasks/clear-completed', { method: 'POST' })).cleared,

    // ==================== 长期记忆 ====================
    listMemories: async (params?: { scope?: MemoryScope; q?: string }): Promise<MemoryMeta[]> =>
      (
        await jsonFetch<{ memories: MemoryMeta[] }>(
          `/api/memories${buildQuery({ scope: params?.scope, q: params?.q?.trim() })}`,
        )
      ).memories,
    getMemoryDetail: (uri: string): Promise<MemoryDetail> =>
      jsonFetch<MemoryDetail>(`/api/memories/detail?uri=${enc(uri)}`),
    saveMemory: async (body: UpsertMemoryRequest): Promise<MemoryMeta> =>
      (await postJson<{ memory: MemoryMeta }>('/api/memories', body, 'PUT')).memory,
    deleteMemory: async (uri: string): Promise<void> => {
      await jsonFetch(`/api/memories?uri=${enc(uri)}`, { method: 'DELETE' });
    },
    governMemories: async (): Promise<MemoryGovernanceResult> =>
      (await jsonFetch<{ result: MemoryGovernanceResult }>('/api/memories/govern', { method: 'POST' })).result,

    // ==================== 系统、屏幕租约、模型配置 ====================
    getSystemHealth: (): Promise<SystemHealth> => jsonFetch<SystemHealth>('/api/health'),
    getScreenLease: async (): Promise<ScreenLeaseState> =>
      (await jsonFetch<{ lease: ScreenLeaseState }>('/api/screen-lease')).lease,
    preemptScreenLease: async (reason?: string): Promise<ScreenLeaseState> =>
      (await postJson<{ lease: ScreenLeaseState }>('/api/screen-lease/preempt', reason ? { reason } : {})).lease,
    resumeScreenLease: (
      sessionId?: string,
    ): Promise<{ resumed: boolean; sessionId: string | null; lease: ScreenLeaseState }> =>
      postJson('/api/screen-lease/resume', sessionId ? { sessionId } : {}),
    getModelSettings: async (): Promise<ModelSettingsView> =>
      (await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model')).settings,
    updateModelSettings: async (body: UpdateModelSettingsRequest): Promise<ModelSettingsView> =>
      (await postJson<{ settings: ModelSettingsView }>('/api/settings/model', body, 'PUT')).settings,
    resetModelSettings: async (): Promise<ModelSettingsView> =>
      (await jsonFetch<{ settings: ModelSettingsView }>('/api/settings/model', { method: 'DELETE' })).settings,
    /** 连通性测试：失败以结果对象返回而非抛错（401 除外，抛 UnauthorizedError） */
    testModelSettings: async (body: UpdateModelSettingsRequest): Promise<ModelConnectionTestResult> => {
      const res = await fetch(url('/api/settings/model/test'), {
        method: 'POST',
        headers: authHeaders(JSON_HEADERS),
        body: JSON.stringify(body),
      });
      if (res.status === 401) throw new UnauthorizedError('访问令牌无效或未配置，请重新输入');
      const data = (await res.json().catch(() => ({}))) as { result?: ModelConnectionTestResult; error?: string };
      if (data.result) return data.result;
      return {
        ok: false,
        model: body.model || '',
        baseUrl: body.baseUrl || '',
        latencyMs: 0,
        error: data.error || `请求失败 (${res.status})`,
      };
    },

    // ==================== 外推通道与 MCP ====================
    listChannels: async (): Promise<NotificationChannelInfo[]> =>
      (await jsonFetch<{ channels: NotificationChannelInfo[] }>('/api/channels')).channels,
    testChannel: (id: NotificationChannelId): Promise<{ result: NotificationDispatchResult }> =>
      jsonFetch(`/api/channels/${enc(id)}/test`, { method: 'POST' }),
    listMcpServers: (): Promise<{ servers: McpServerStatus[]; configs: McpServerConfigView[] }> =>
      jsonFetch('/api/mcp/servers'),
    upsertMcpServer: (
      body: UpsertMcpServerRequest,
    ): Promise<{
      config: McpServerConfigView;
      configs: McpServerConfigView[];
      servers: McpServerStatus[];
      serverStatus: McpServerStatus | null;
      toolCount: number;
    }> => postJson('/api/mcp/servers', body),
    toggleMcpServer: (
      id: string,
      enabled: boolean,
    ): Promise<{
      config: McpServerConfigView;
      configs: McpServerConfigView[];
      servers: McpServerStatus[];
      toolCount: number;
    }> => postJson(`/api/mcp/servers/${enc(id)}/toggle`, { enabled }, 'PATCH'),
    deleteMcpServer: (
      id: string,
    ): Promise<{ removed: boolean; configs: McpServerConfigView[]; servers: McpServerStatus[]; toolCount: number }> =>
      jsonFetch(`/api/mcp/servers/${enc(id)}`, { method: 'DELETE' }),
    reloadMcpServers: (): Promise<{ servers: McpServerStatus[]; configs: McpServerConfigView[]; toolCount: number }> =>
      jsonFetch('/api/mcp/reload', { method: 'POST' }),

    // ==================== 个人微信 Bot ====================
    getWechatStatus: async (): Promise<WechatBotStatus> =>
      (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/status')).status,
    startWechatLogin: async (): Promise<WechatBotStatus> =>
      (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/login/start', { method: 'POST' })).status,
    submitWechatVerifyCode: async (code: string): Promise<WechatBotStatus> =>
      (await postJson<{ status: WechatBotStatus }>('/api/wechat/login/verify-code', { code })).status,
    cancelWechatLogin: async (): Promise<WechatBotStatus> =>
      (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/login/cancel', { method: 'POST' })).status,
    reconnectWechat: async (): Promise<WechatBotStatus> =>
      (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/reconnect', { method: 'POST' })).status,
    logoutWechat: async (): Promise<WechatBotStatus> =>
      (await jsonFetch<{ status: WechatBotStatus }>('/api/wechat/logout', { method: 'POST' })).status,
    testWechatPush: (): Promise<{ ok: boolean; status: WechatBotStatus }> =>
      jsonFetch('/api/wechat/test', { method: 'POST' }),

    // ==================== SSE 事件流 ====================
    subscribeSession: (
      id: string,
      onEvent: (ev: AgentEvent) => void,
      onDisconnect?: () => void,
      options?: EventStreamOptions,
    ): (() => void) =>
      subscribe<AgentEvent>(`/api/sessions/${enc(id)}/events`, SESSION_EVENT_TYPES, onEvent, onDisconnect, options),
    subscribeGlobalEvents: (onEvent: (ev: GlobalEvent) => void, options?: EventStreamOptions): (() => void) =>
      subscribe<GlobalEvent>('/api/events', GLOBAL_EVENT_TYPES, onEvent, undefined, options),
  };
}

export type BrainClient = ReturnType<typeof createBrainClient>;
