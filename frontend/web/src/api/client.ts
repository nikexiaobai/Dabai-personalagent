import type {
  ChatMessage,
  HealthResponse,
  MemoryResponse,
  SessionSummary,
  SseEvent,
} from '../types/agent';
import { buildEndpoint } from './config';

async function parseJsonResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
}

export class LiveApiClient {
  private baseUrl: string;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  setBaseUrl(baseUrl: string): void {
    this.baseUrl = baseUrl;
  }

  private url(path: string): string {
    return buildEndpoint(this.baseUrl, path);
  }

  async checkHealth(): Promise<HealthResponse> {
    const res = await fetch(this.url('/health'));
    return parseJsonResponse<HealthResponse>(res);
  }

  async listSessions(): Promise<SessionSummary[]> {
    const res = await fetch(this.url('/api/sessions'));
    const data = await parseJsonResponse<{ sessions: SessionSummary[] }>(res);
    return data.sessions;
  }

  async createSession(title?: string): Promise<SessionSummary> {
    const res = await fetch(this.url('/api/sessions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    });
    const data = await parseJsonResponse<{ session: SessionSummary }>(res);
    return data.session;
  }

  async getSession(
    id: string,
  ): Promise<{ session: SessionSummary; messages: ChatMessage[] }> {
    const res = await fetch(this.url(`/api/sessions/${encodeURIComponent(id)}`));
    return parseJsonResponse<{
      session: SessionSummary;
      messages: ChatMessage[];
    }>(res);
  }

  async deleteSession(id: string): Promise<void> {
    const res = await fetch(this.url(`/api/sessions/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
    await parseJsonResponse<{ ok: boolean }>(res);
  }

  async getMemory(): Promise<MemoryResponse> {
    const res = await fetch(this.url('/api/memory'));
    return parseJsonResponse<MemoryResponse>(res);
  }

  async saveMemory(content: string): Promise<void> {
    const res = await fetch(this.url('/api/memory'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    await parseJsonResponse<{ ok: boolean }>(res);
  }

  async submitConfirm(id: string, approved: boolean): Promise<void> {
    const res = await fetch(this.url('/api/confirm'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, approved }),
    });
    await parseJsonResponse<{ ok: boolean }>(res);
  }

  async streamChat(
    sessionId: string,
    message: string,
    onEvent: (event: SseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(this.url('/api/chat'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ sessionId, message }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(errText || `SSE 连接失败 (${res.status})`);
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('后端响应流不可读');
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const emitFrame = (rawFrame: string) => {
      const trimmed = rawFrame.trim();
      if (!trimmed) return;
      let eventType = 'delta';
      const dataLines: string[] = [];

      for (const line of trimmed.split(/\r?\n/)) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) return;
      const payloadRaw = dataLines.join('\n');
      try {
        const parsed = JSON.parse(payloadRaw) as Record<string, unknown>;
        onEvent({ type: eventType, data: parsed } as SseEvent);
      } catch {
        if (eventType === 'delta') {
          onEvent({ type: 'delta', data: { text: payloadRaw } });
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          emitFrame(frame);
        }
      }
      if (buffer.trim()) {
        emitFrame(buffer);
      }
    } finally {
      reader.releaseLock();
    }
  }
}
