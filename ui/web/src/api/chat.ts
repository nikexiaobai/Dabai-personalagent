import type {
  AgentEvent,
  AgentProfile,
  GlobalEvent,
  MemoryDetail,
  MemoryMeta,
  SendPromptRequest,
  SessionSummary,
  SystemHealth,
  UpsertAgentRequest,
  UpsertMemoryRequest,
} from '@dabai/shared';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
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
  await fetch(`/api/agents/${encodeURIComponent(id)}/read`, { method: 'POST' });
};

export function subscribeGlobalEvents(onEvent: (ev: GlobalEvent) => void): () => void {
  const es = new EventSource('/api/events');
  const handle = (e: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(e.data) as GlobalEvent);
    } catch {
      // ignore
    }
  };
  const types: GlobalEvent['type'][] = ['agent_notification', 'agents_changed'];
  types.forEach((t) => es.addEventListener(t, handle as EventListener));
  return () => {
    types.forEach((t) => es.removeEventListener(t, handle as EventListener));
    es.close();
  };
}

// ==================== 系统与记忆 ====================

export const getSystemHealth = (): Promise<SystemHealth> => jsonFetch<SystemHealth>('/api/health');

export const listMemories = async (): Promise<MemoryMeta[]> =>
  (await jsonFetch<{ memories: MemoryMeta[] }>('/api/memories')).memories;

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
  await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

export const sendPrompt = (id: string, body: SendPromptRequest) =>
  jsonFetch(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), ...body }),
  });

export const abortSession = async (id: string): Promise<void> => {
  await fetch(`/api/sessions/${encodeURIComponent(id)}/abort`, { method: 'POST' });
};

export function subscribeSession(id: string, onEvent: (ev: AgentEvent) => void): () => void {
  const es = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events`);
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
