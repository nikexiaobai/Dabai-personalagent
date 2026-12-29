import type { AppConfig } from '../config/env.js';
import type { ChatMessage, ToolCall, ToolSpec } from '../types/index.js';

export class ModelError extends Error {}

function toModelMessage({ role, content, toolCalls, toolCallId }: ChatMessage) {
  if (role === 'tool') return { role, content, tool_call_id: toolCallId };
  if (role === 'assistant' && toolCalls?.length) {
    return {
      role,
      content: content || null,
      tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({
        id,
        type: 'function',
        function: { name, arguments: args },
      })),
    };
  }
  return { role, content };
}

// UTF-8 字符和 SSE 分隔符都可能跨网络分块，按完整事件交付。
async function* readEvents(body: NonNullable<Response['body']>) {
  let pending = '';
  let size = 0;
  for await (const text of body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    size += text.length;
    if (size > 16 * 1024 * 1024) throw new ModelError('模型响应过大，请缩小提问范围。');
    const frames = (pending + text).split(/\r?\n\r?\n/);
    pending = frames.pop()!;
    yield* frames;
  }
  if (pending.trim()) yield pending;
}

interface ToolDelta {
  index: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface Choice {
  delta?: { content?: string | null; tool_calls?: ToolDelta[] };
  finish_reason?: string | null;
}

function addToolDelta(calls: Map<number, ToolCall>, part: ToolDelta) {
  const { index, id, function: fn } = part;
  const call = calls.get(index) ?? { id: '', name: '', arguments: '' };
  if (
    !Number.isInteger(index) || index < 0 ||
    (id && call.id && id !== call.id) ||
    [id, fn?.name, fn?.arguments].some((v) => v != null && typeof v !== 'string')
  ) {
    throw new ModelError('模型返回的工具调用格式不正确。');
  }
  if (id) call.id = id;
  call.name += fn?.name ?? '';
  call.arguments += fn?.arguments ?? '';
  calls.set(index, call);
}

async function readCompletion(
  body: NonNullable<Response['body']>,
  onDelta: (text: string) => Promise<void>,
  signal: AbortSignal,
  apiKey: string,
) {
  const calls = new Map<number, ToolCall>();
  let content = '';
  let pending = '';
  let finished = false;
  for await (const frame of readEvents(body)) {
    signal.throwIfAborted();
    const lines = frame.split(/\r?\n/);
    if (lines.some((line) => /^event:\s*error\s*$/.test(line))) {
      throw new ModelError('模型服务返回错误。');
    }
    const data = lines.filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart()).join('\n').trim();
    if (!data) continue;
    if (data === '[DONE]') {
      finished = true;
      break;
    }
    const chunk: { error?: unknown; choices?: Choice[] } = JSON.parse(data);
    if (chunk.error) throw new ModelError('模型服务返回错误。');
    const choice = chunk.choices?.[0];
    if (!choice) continue; // 用量统计等无内容的事件
    const { delta, finish_reason: reason } = choice;
    if (delta?.content != null && typeof delta.content !== 'string') {
      throw new ModelError('模型返回的文本格式不正确。');
    }
    if (delta?.content) {
      // 暂存和密钥前缀匹配的末尾文本，避免回显的密钥被拆成多帧后泄露。
      const next = pending + delta.content;
      if (next.includes(apiKey)) {
        throw new ModelError('模型响应包含敏感信息，已中止转发。');
      }
      let cut = Math.max(0, next.length - apiKey.length + 1);
      while (cut < next.length && !apiKey.startsWith(next.slice(cut))) cut++;
      pending = next.slice(cut);
      content += delta.content;
      if (cut) await onDelta(next.slice(0, cut));
    }
    for (const part of delta?.tool_calls ?? []) addToolDelta(calls, part);
    if (reason) {
      if (reason !== 'stop' && reason !== 'tool_calls') {
        throw new ModelError('模型未能完成回复，请调整提问后重试。');
      }
      if (reason === 'tool_calls' && !calls.size) throw new ModelError('模型未返回工具调用。');
      finished = true;
    }
  }
  if (!finished) throw new ModelError('模型响应流意外中断，请重试。');
  if (!content && !calls.size) throw new ModelError('模型返回了空回复。');

  const toolCalls = [...calls].sort(([a], [b]) => a - b).map(([, call]) => call);
  if (
    toolCalls.some((call) => !call.id || !call.name) ||
    new Set(toolCalls.map((call) => call.id)).size !== calls.size
  ) {
    throw new ModelError('模型返回的工具调用缺失字段或 ID 重复。');
  }
  if (toolCalls.some((call) => [call.id, call.name, call.arguments].some((value) => value.includes(apiKey)))) {
    throw new ModelError('模型响应包含敏感信息，已中止转发。');
  }
  if (pending) await onDelta(pending);
  return { content, toolCalls };
}

export async function streamCompletion(
  config: AppConfig,
  messages: ChatMessage[],
  tools: ToolSpec[],
  onDelta: (text: string) => Promise<void>,
  signal: AbortSignal,
): Promise<{ content: string; toolCalls: ToolCall[] }> {
  if (!config.llmApiKey) throw new ModelError('请在项目根目录 .env 中配置 LLM_API_KEY 并重启后端。');

  const timeout = AbortSignal.timeout(120_000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  try {
    const response = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      signal: requestSignal,
      headers: {
        Authorization: `Bearer ${config.llmApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: config.llmModel,
        stream: true,
        messages: messages.map(toModelMessage),
        tools: tools.length
          ? tools.map(({ name, description, parameters }) => ({
              type: 'function',
              function: { name, description, parameters },
            }))
          : undefined,
      }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ModelError(`模型请求失败（HTTP ${response.status}），请检查模型配置。`);
    }
    return await readCompletion(response.body, onDelta, requestSignal, config.llmApiKey);
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new ModelError('模型请求超时，请稍后重试。');
    if (error instanceof ModelError) throw error;
    // 网络和 JSON 解析异常可能携带请求地址或响应片段，不能透传。
    throw new ModelError('模型服务连接失败或流式响应格式错误。');
  }
}
