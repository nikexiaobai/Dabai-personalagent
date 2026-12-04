import type {
  AgentEvent,
  SendPromptRequest,
  SendPromptResponse,
  SessionDetail,
  SessionSummary,
} from '@dabai/shared';

export async function listSessions(): Promise<SessionSummary[]> {
  const res = await fetch('/api/sessions');
  if (!res.ok) throw new Error(`获取会话列表失败 (${res.status})`);
  const data = (await res.json()) as { sessions: SessionSummary[] };
  return data.sessions;
}

export async function createSession(title?: string): Promise<SessionSummary> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
  });
  if (!res.ok) throw new Error(`创建会话失败 (${res.status})`);
  const data = (await res.json()) as { session: SessionSummary };
  return data.session;
}

export async function getSessionDetail(sessionId: string): Promise<SessionDetail | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`获取会话详情失败 (${res.status})`);
  const data = (await res.json()) as { session: SessionDetail };
  return data.session;
}

export async function deleteSession(sessionId: string): Promise<void> {
  await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
}

export async function sendPrompt(
  sessionId: string,
  req: SendPromptRequest,
): Promise<SendPromptResponse> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `发送消息失败 (${res.status})`);
  }
  return (await res.json()) as SendPromptResponse;
}

export async function abortSession(sessionId: string): Promise<void> {
  await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, { method: 'POST' });
}

const AGENT_EVENT_TYPES: AgentEvent['type'][] = [
  'snapshot',
  'agent_start',
  'turn_start',
  'message_created',
  'message_delta',
  'message_end',
  'tool_start',
  'tool_end',
  'queue_updated',
  'checkpoint',
  'agent_end',
  'error',
];

/**
 * 订阅指定会话的 Pi Durable SSE 事件流（原生 EventSource 自动断线重连 + 快照同步）
 */
export function subscribeSessionEvents(
  sessionId: string,
  onEvent: (event: AgentEvent) => void,
): () => void {
  const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/events`);

  const handle = (e: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(e.data) as AgentEvent;
      onEvent(parsed);
    } catch {
      // ignore malformed frame
    }
  };

  for (const type of AGENT_EVENT_TYPES) {
    source.addEventListener(type, handle as EventListener);
  }

  return () => {
    for (const type of AGENT_EVENT_TYPES) {
      source.removeEventListener(type, handle as EventListener);
    }
    source.close();
  };
}
