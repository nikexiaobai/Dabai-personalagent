import type { ChatMessage, StreamDoneEvent } from '@dabai/shared';

export interface StreamCallbacks {
  onDelta: (text: string) => Promise<void> | void;
  onDone: (meta: StreamDoneEvent) => Promise<void> | void;
}

const SYSTEM_PROMPT =
  '你是 Dabai（大白），一个简洁、可靠、务实的个人 AI 助手。回答清晰直接，不啰嗦。';

// 调用方未传 sessionId 时的兜底会话标识：进程内保持稳定，保证多轮对话命中上游缓存
const DEFAULT_SESSION_ID = `dabai-${crypto.randomUUID()}`;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

/**
 * 本地模拟流式回复（未配置 LLM_API_KEY 时的默认降级模式）
 */
async function streamMockReply(
  messages: ChatMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const reply = [
    `收到！你刚才发给我的消息是：「${lastUser}」。\n\n`,
    '这条回复正通过 `brain` 后端的 **SSE 流式接口**（`POST /api/chat/stream`）逐段推送过来。\n\n',
    '目前未检测到 `LLM_API_KEY`，所以正在使用本地模拟流；只要在 `brain/.env` 里填入任意兼容 OpenAI 的 Key 和 Base URL，就能立刻切换为真实大模型流式对话。',
  ].join('');

  // 按小片段推送，模拟真实 token 流
  const chunkSize = 4;
  for (let i = 0; i < reply.length; i += chunkSize) {
    if (signal?.aborted) return;
    await callbacks.onDelta(reply.slice(i, i + chunkSize));
    await sleep(28, signal);
  }

  await callbacks.onDone({ finishReason: 'stop', mode: 'mock' });
}

/**
 * 调用兼容 OpenAI Chat Completions 的真实流式接口，并做流式结束完整性校验
 */
async function streamOpenAICompatible(
  messages: ChatMessage[],
  sessionId: string | undefined,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const apiKey = process.env.LLM_API_KEY!.trim();
  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    // OpenCode Go 要求客户端表明身份，便于路由与提示词缓存统计
    'User-Agent': 'dabai-brain/0.1',
  };

  // OpenCode Go 网关强制要求每个会话稳定的 session id，否则直接 400
  if (baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = sessionId || DEFAULT_SESSION_ID;
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      stream: true,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    }),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    throw new Error(`上游模型请求失败 (${response.status}): ${errText.slice(0, 200)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finishReason: string | null = null;
  let sawDoneSentinel = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;

      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        sawDoneSentinel = true;
        continue;
      }

      const parsed = JSON.parse(payload) as {
        choices?: Array<{
          delta?: { content?: string | null };
          finish_reason?: string | null;
        }>;
      };

      const choice = parsed.choices?.[0];
      const deltaText = choice?.delta?.content;
      if (deltaText) {
        await callbacks.onDelta(deltaText);
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason;
      }
    }
  }

  // 基础的 SSE 完整结束校验：防止网络中途截断被当成正常完成
  if (!sawDoneSentinel && !finishReason) {
    throw new Error('上游流式响应异常中断（未收到完整结束标记）');
  }

  await callbacks.onDone({
    finishReason: finishReason ?? 'stop',
    mode: 'llm',
  });
}

export async function runStreamChat(
  messages: ChatMessage[],
  sessionId: string | undefined,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  if (process.env.LLM_API_KEY?.trim()) {
    await streamOpenAICompatible(messages, sessionId, callbacks, signal);
    return;
  }
  await streamMockReply(messages, callbacks, signal);
}
