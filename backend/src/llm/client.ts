import type { AppConfig } from '../config/env.js';
import type { ChatMessage, ToolCall, ToolSpec } from '../types/index.js';

export interface LlmStreamResult {
  content: string;
  toolCalls: ToolCall[];
}

interface OpenAiChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
}

function toWireMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      return {
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.arguments,
          },
        })),
      };
    }
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: msg.content,
      };
    }
    return {
      role: msg.role,
      content: msg.content,
    };
  });
}

export class LlmClient {
  constructor(private readonly config: AppConfig) {}

  async streamChat(params: {
    messages: ChatMessage[];
    tools: ToolSpec[];
    onDelta: (text: string) => Promise<void>;
    signal?: AbortSignal;
  }): Promise<LlmStreamResult> {
    if (!this.config.llmApiKey) {
      throw new Error(
        '未配置 LLM_API_KEY：请复制根目录 .env.example 为 .env 并填入模型密钥后重启后端。',
      );
    }

    const endpoint = `${this.config.llmBaseUrl}/chat/completions`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.llmApiKey}`,
      },
      body: JSON.stringify({
        model: this.config.llmModel,
        stream: true,
        messages: toWireMessages(params.messages),
        tools: params.tools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
      }),
      signal: params.signal,
    });

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `LLM 请求失败 (HTTP ${response.status}): ${detail.slice(0, 300)}`,
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    const toolMap = new Map<number, ToolCall>();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        let parsed: OpenAiChunk;
        try {
          parsed = JSON.parse(payload) as OpenAiChunk;
        } catch {
          continue;
        }

        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          content += delta.content;
          await params.onDelta(delta.content);
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const part of delta.tool_calls) {
            const existing = toolMap.get(part.index) ?? {
              id: part.id ?? `call_${part.index}`,
              name: '',
              arguments: '',
            };
            if (part.id) existing.id = part.id;
            if (part.function?.name) existing.name += part.function.name;
            if (part.function?.arguments) {
              existing.arguments += part.function.arguments;
            }
            toolMap.set(part.index, existing);
          }
        }
      }
    }

    const toolCalls = Array.from(toolMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([, call]) => call)
      .filter((call) => call.name.length > 0);

    return { content, toolCalls };
  }
}
