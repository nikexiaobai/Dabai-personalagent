export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface ChatMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  createdAt: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
}

export interface ConfirmRequestEvent {
  id: string;
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs: number;
}

export interface ToolTraceItem {
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  output?: string;
}

export type StreamCallbacks = {
  onDelta: (text: string) => void;
  onToolStart: (payload: {
    callId: string;
    tool: string;
    args: Record<string, unknown>;
  }) => void;
  onConfirmRequest: (payload: ConfirmRequestEvent) => void;
  onToolResult: (payload: {
    callId: string;
    tool: string;
    ok: boolean;
    output: string;
  }) => void;
  onDone: (payload: { sessionId: string; steps: number }) => void;
  onError: (payload: { message: string }) => void;
};

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${detail || res.statusText}`);
  }
  return (await res.json()) as T;
}

export const apiClient = {
  listSessions(): Promise<{ sessions: SessionSummary[] }> {
    return requestJson('/api/sessions');
  },

  createSession(title?: string): Promise<{ session: SessionSummary }> {
    return requestJson('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
  },

  loadSession(
    sessionId: string,
  ): Promise<{ session: SessionSummary; messages: ChatMessage[] }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`);
  },

  deleteSession(sessionId: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  getMemory(): Promise<{ content: string; skills: SkillSummary[] }> {
    return requestJson('/api/memory');
  },

  saveMemory(content: string): Promise<{ ok: boolean }> {
    return requestJson('/api/memory', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
  },

  submitConfirm(id: string, approved: boolean): Promise<{ ok: boolean }> {
    return requestJson('/api/confirm', {
      method: 'POST',
      body: JSON.stringify({ id, approved }),
    });
  },

  async streamChat(
    sessionId: string,
    message: string,
    callbacks: StreamCallbacks,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message }),
      signal,
    });

    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      throw new Error(`对话请求失败 (HTTP ${res.status}): ${detail}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        let eventName = 'message';
        const dataLines: string[] = [];

        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }

        if (dataLines.length === 0) continue;
        const raw = dataLines.join('\n');
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          continue;
        }

        switch (eventName) {
          case 'delta':
            callbacks.onDelta((data as { text: string }).text);
            break;
          case 'tool_start':
            callbacks.onToolStart(
              data as {
                callId: string;
                tool: string;
                args: Record<string, unknown>;
              },
            );
            break;
          case 'confirm_request':
            callbacks.onConfirmRequest(data as ConfirmRequestEvent);
            break;
          case 'tool_result':
            callbacks.onToolResult(
              data as {
                callId: string;
                tool: string;
                ok: boolean;
                output: string;
              },
            );
            break;
          case 'done':
            callbacks.onDone(data as { sessionId: string; steps: number });
            break;
          case 'error':
            callbacks.onError(data as { message: string });
            break;
        }
      }
    }
  },
};
