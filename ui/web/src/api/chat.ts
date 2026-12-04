import type { AgentEvent, SendPromptRequest, SessionSummary } from '@dabai/shared';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
}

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
