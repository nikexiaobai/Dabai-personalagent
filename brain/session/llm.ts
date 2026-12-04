import type { AgentTool } from '../skills/registry.ts';
import { getLLMConfig } from '../vault/secrets.ts';

export type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ParsedToolCall {
  id: string;
  name: string;
  rawArgs: string;
  args: Record<string, unknown>;
}

const FALLBACK_SESSION = `dabai-${crypto.randomUUID()}`;

function buildHeaders(apiKey: string, baseUrl: string, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'dabai-brain/0.3',
  };
  if (baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = sessionId || FALLBACK_SESSION;
  }
  return headers;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function mockStream(
  messages: WireMessage[],
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<{ content: string; toolCalls: ParsedToolCall[]; finishReason: string }> {
  const last = messages[messages.length - 1];
  if (last?.role === 'user' && /(几点|时间|日期)/.test(last.content)) {
    return {
      content: '',
      toolCalls: [{ id: `call_${Date.now()}`, name: 'get_current_time', rawArgs: '{}', args: {} }],
      finishReason: 'tool_calls',
    };
  }
  const text =
    last?.role === 'tool'
      ? `工具返回结果：\n\n\`\`\`text\n${last.content}\n\`\`\``
      : `收到！当前未配置 \`LLM_API_KEY\`，正使用本地模拟流回复。`;

  for (let i = 0; i < text.length; i += 4) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    onDelta(text.slice(i, i + 4));
    await new Promise((r) => setTimeout(r, 25));
  }
  return { content: text, toolCalls: [], finishReason: 'stop' };
}

/**
 * 主对话模型流式调用（含 Tool Calling 流式组装与完整结束校验）
 */
export async function streamLLM(params: {
  messages: WireMessage[];
  tools: AgentTool[];
  sessionId: string;
  signal: AbortSignal;
  onDelta: (text: string) => void;
}): Promise<{ content: string; toolCalls: ParsedToolCall[]; finishReason: string }> {
  const { apiKey, baseUrl, model } = getLLMConfig();
  if (!apiKey) return mockStream(params.messages, params.onDelta, params.signal);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(apiKey, baseUrl, params.sessionId),
    signal: params.signal,
    body: JSON.stringify({
      model,
      stream: true,
      messages: params.messages,
      tools: params.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`模型请求失败 (${res.status}): ${(await res.text().catch(() => '')).slice(0, 200)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const builders = new Map<number, { id: string; name: string; rawArgs: string }>();
  let buf = '';
  let content = '';
  let finishReason: string | null = null;
  let sawDone = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';

    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === '[DONE]') {
        sawDone = true;
        continue;
      }

      const choice = (JSON.parse(payload) as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          finish_reason?: string | null;
        }>;
      }).choices?.[0];

      if (choice?.delta?.content) {
        content += choice.delta.content;
        params.onDelta(choice.delta.content);
      }
      for (const tc of choice?.delta?.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const b = builders.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: '', rawArgs: '' };
        if (tc.id) b.id = tc.id;
        if (tc.function?.name) b.name += tc.function.name;
        if (tc.function?.arguments) b.rawArgs += tc.function.arguments;
        builders.set(idx, b);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    }
  }

  if (!sawDone && !finishReason) throw new Error('上游流式响应异常中断（未收到完整结束标记）');

  const toolCalls = [...builders.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({ ...b, args: parseArgs(b.rawArgs) }))
    .filter((t) => t.name);

  return { content, toolCalls, finishReason: finishReason ?? 'stop' };
}

/**
 * Alma 风格快小模型调用（后台专用：自动起标题、记忆提炼反思，不阻塞主对话）
 */
export async function callToolModel(systemPrompt: string, userPrompt: string): Promise<string | null> {
  const { apiKey, baseUrl, toolModel } = getLLMConfig();
  if (!apiKey) return null;

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(apiKey, baseUrl, 'dabai-tool-model'),
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        model: toolModel,
        stream: false,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}
