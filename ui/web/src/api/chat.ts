import type {
  ChatMessage,
  StreamChatRequest,
  StreamDeltaEvent,
  StreamErrorEvent,
} from '@dabai/shared';

export interface StreamChatOptions {
  sessionId: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
  onDelta: (text: string) => void;
  onDone?: () => void;
  onError?: (message: string) => void;
}

/**
 * 调用 brain 后端 POST /api/chat/stream 并解析 SSE 事件流
 */
export async function streamChat({
  sessionId,
  messages,
  signal,
  onDelta,
  onDone,
  onError,
}: StreamChatOptions): Promise<void> {
  const requestBody: StreamChatRequest = { sessionId, messages };
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    throw new Error(errText || `请求失败 (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';
  let sawDone = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }

      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        continue;
      }

      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;

      const data = JSON.parse(payload) as Partial<StreamDeltaEvent & StreamErrorEvent>;

      if (currentEvent === 'delta' && data.text) {
        onDelta(data.text);
      } else if (currentEvent === 'done') {
        sawDone = true;
        onDone?.();
      } else if (currentEvent === 'error') {
        onError?.(data.message || '后端流式回复异常');
        return;
      }
    }
  }

  if (!sawDone) {
    onError?.('连接意外中断，未收到完整的流式结束信号');
  }
}
