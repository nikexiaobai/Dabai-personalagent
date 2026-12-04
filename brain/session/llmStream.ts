import type { AgentTool } from '../skills/registry.ts';

export interface LLMToolCall {
  id: string;
  name: string;
  argumentsRaw: string;
  args: Record<string, unknown>;
}

export type LLMWireMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    }
  | {
      role: 'tool';
      tool_call_id: string;
      content: string;
    };

export interface LLMStreamResult {
  content: string;
  toolCalls: LLMToolCall[];
  finishReason: string;
  mode: 'llm' | 'mock';
}

export interface LLMStreamOptions {
  messages: LLMWireMessage[];
  tools: AgentTool[];
  sessionId?: string;
  signal?: AbortSignal;
  onDelta: (text: string) => Promise<void> | void;
}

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

function safeParseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { raw };
  }
}

/**
 * 本地模拟流式回复（未配置 LLM_API_KEY 时的默认降级模式，同时可演示 Pi Tool Loop）
 */
async function streamMockCompletion(options: LLMStreamOptions): Promise<LLMStreamResult> {
  const { messages, signal, onDelta } = options;
  const lastMsg = messages[messages.length - 1];

  // 如果刚执行完工具，直接基于工具结果流式总结
  if (lastMsg?.role === 'tool') {
    const summary = `我已经调用本地只读工具拿到结果了：\n\n\`\`\`text\n${lastMsg.content}\n\`\`\`\n\n这是按 **Pi Agent Loop**（思考 → 调工具 → 拿结果 → 继续流式总结）跑完的一次完整循环。`;
    for (let i = 0; i < summary.length; i += 4) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await onDelta(summary.slice(i, i + 4));
      await sleep(22, signal);
    }
    return { content: summary, toolCalls: [], finishReason: 'stop', mode: 'mock' };
  }

  const lastUser =
    [...messages].reverse().find((m): m is { role: 'user'; content: string } => m.role === 'user')
      ?.content ?? '';

  // 演示本地工具调用闭环
  if (/(几点|时间|日期|今天星期)/.test(lastUser)) {
    return {
      content: '',
      toolCalls: [
        {
          id: `call_mock_${Date.now()}`,
          name: 'get_current_time',
          argumentsRaw: '{}',
          args: {},
        },
      ],
      finishReason: 'tool_calls',
      mode: 'mock',
    };
  }

  if (/(目录|文件列表|项目结构|有哪些文件)/.test(lastUser)) {
    return {
      content: '',
      toolCalls: [
        {
          id: `call_mock_${Date.now()}`,
          name: 'list_workspace_files',
          argumentsRaw: '{"path":"."}',
          args: { path: '.' },
        },
      ],
      finishReason: 'tool_calls',
      mode: 'mock',
    };
  }

  const reply = [
    `收到！你刚才说的是：「${lastUser}」。\n\n`,
    '当前已切到 **Pi Agent Loop + SQLite 持久化引擎**：\n',
    '- 对话历史和每步检查点会实时落盘到 `brain/storage/dabai.db`（刷新页面不丢）；\n',
    '- 运行中你可以随时输入 **Steer（立刻纠偏）** 或 **Follow-up（排队跟进）**；\n',
    '- 试着问我“现在几点了”或“看看项目目录有哪些文件”，可以直接体验内置 L0 工具循环。',
  ].join('');

  for (let i = 0; i < reply.length; i += 4) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    await onDelta(reply.slice(i, i + 4));
    await sleep(26, signal);
  }

  return { content: reply, toolCalls: [], finishReason: 'stop', mode: 'mock' };
}

/**
 * 调用兼容 OpenAI Chat Completions 的真实流式接口（完整保留 OpenCode Go 支持 + Tool Calls 流式组装 + 完整结束校验）
 */
async function streamOpenAICompatible(options: LLMStreamOptions): Promise<LLMStreamResult> {
  const { messages, tools, sessionId, signal, onDelta } = options;
  const apiKey = process.env.LLM_API_KEY!.trim();
  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.LLM_MODEL || 'deepseek-v4.1-flash';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'dabai-brain/0.2',
  };

  if (baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = sessionId || DEFAULT_SESSION_ID;
  }

  const body: Record<string, unknown> = {
    model,
    stream: true,
    messages,
  };

  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    throw new Error(`上游模型请求失败 (${response.status}): ${errText.slice(0, 240)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let finishReason: string | null = null;
  let sawDoneSentinel = false;

  const toolCallBuilders = new Map<
    number,
    { id: string; name: string; argumentsRaw: string }
  >();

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
      if (!payload) continue;
      if (payload === '[DONE]') {
        sawDoneSentinel = true;
        continue;
      }

      const parsed = JSON.parse(payload) as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
      };

      const choice = parsed.choices?.[0];
      const deltaText = choice?.delta?.content;
      if (deltaText) {
        content += deltaText;
        await onDelta(deltaText);
      }

      const deltaTools = choice?.delta?.tool_calls;
      if (Array.isArray(deltaTools)) {
        for (const tc of deltaTools) {
          const idx = tc.index ?? 0;
          const builder = toolCallBuilders.get(idx) ?? {
            id: tc.id || `call_${idx}_${Date.now()}`,
            name: '',
            argumentsRaw: '',
          };
          if (tc.id) builder.id = tc.id;
          if (tc.function?.name) builder.name += tc.function.name;
          if (tc.function?.arguments) builder.argumentsRaw += tc.function.arguments;
          toolCallBuilders.set(idx, builder);
        }
      }

      if (choice?.finish_reason) {
        finishReason = choice.finish_reason;
      }
    }
  }

  if (!sawDoneSentinel && !finishReason) {
    throw new Error('上游流式响应异常中断（未收到完整结束标记）');
  }

  const toolCalls: LLMToolCall[] = [...toolCallBuilders.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({
      id: b.id,
      name: b.name,
      argumentsRaw: b.argumentsRaw,
      args: safeParseJsonObject(b.argumentsRaw),
    }))
    .filter((tc) => tc.name.length > 0);

  return {
    content,
    toolCalls,
    finishReason: finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
    mode: 'llm',
  };
}

export async function streamLLMCompletion(options: LLMStreamOptions): Promise<LLMStreamResult> {
  if (process.env.LLM_API_KEY?.trim()) {
    return streamOpenAICompatible(options);
  }
  return streamMockCompletion(options);
}
