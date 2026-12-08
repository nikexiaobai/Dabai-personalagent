/**
 * 大模型调用底座：只依赖 vault 读取模型配置，严禁 import session / tools / memory 等业务子域。
 * 工具与图片使用最小结构类型，业务侧的 AgentTool / ToolImageAttachment 结构兼容即可传入。
 */
import type { ModelConnectionTestResult } from '@dabai/shared';
import { getLLMConfig, type LLMConfig } from '../vault/secrets.ts';

export interface LLMImageInput {
  mimeType: string;
  base64: string;
  label?: string;
}

export interface LLMToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type WireMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | WireContentPart[]; ephemeralVision?: boolean }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export const DEFAULT_VISION_HEADER =
  '[系统视觉回传] 以下是刚刚工具返回的最新画面，请结合图像细节继续完成任务：';

/**
 * 构造临时视觉回传消息（仅存于当前运行态内存，不写入 SQLite 历史）
 */
export function buildVisionUserMessage(
  images: LLMImageInput[],
  headerText = DEFAULT_VISION_HEADER,
): WireMessage {
  const parts: WireContentPart[] = [{ type: 'text', text: headerText }];
  for (const img of images) {
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
    });
  }
  return { role: 'user', content: parts, ephemeralVision: true };
}

/**
 * 截图单轮「用后即焚」：
 * 大模型消费完本轮临时桌面/浏览器截图后立即销毁内存中的 base64 画面，绝不滞留内存或落盘 SQLite。
 * 若该消息同时承载了非默认业务文本（例如 L3 审批执行回执），保留文本部分、仅焚毁图像数据。
 */
export function burnEphemeralVisionMessages(wire: WireMessage[]): number {
  let burnedImages = 0;
  for (let i = 0; i < wire.length; i += 1) {
    const m = wire[i];
    if (m.role === 'user' && m.ephemeralVision && Array.isArray(m.content)) {
      const imgCount = m.content.filter((p) => p.type === 'image_url').length;
      const customTexts = m.content
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text.trim())
        .filter((t) => Boolean(t) && t !== DEFAULT_VISION_HEADER);
      burnedImages += imgCount;
      const burnNotice = `[本轮桌面视觉截图（${imgCount} 张）已按 Screen Lease 策略用后即焚，历史视觉画面已省略]`;
      wire[i] = {
        role: 'user',
        content: customTexts.length > 0 ? `${customTexts.join('\n')}\n\n${burnNotice}` : burnNotice,
      };
    }
  }
  return burnedImages;
}

/**
 * 折叠较早轮次的临时视觉截图，防止多步电脑操控时请求体与视觉 Token 滚雪球膨胀
 */
export function compactOlderVisionMessages(wire: WireMessage[]): number {
  return burnEphemeralVisionMessages(wire);
}

/**
 * 剥离内部标记字段，输出严格符合 OpenAI / DeepSeek Chat Completions 规范的消息数组
 */
export function serializeWireMessages(messages: WireMessage[]): Array<Record<string, unknown>> {
  return messages.map((m) => {
    if (m.role === 'user') {
      return { role: 'user', content: m.content };
    }
    return { ...m };
  });
}

function extractTextFromWireContent(content: string | WireContentPart[] | null | undefined): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  return content.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n');
}

export interface ParsedToolCall {
  id: string;
  name: string;
  rawArgs: string;
  args: Record<string, unknown>;
  parseError?: string;
}

const FALLBACK_SESSION = `dabai-${crypto.randomUUID()}`;

function buildHeaders(apiKey: string, baseUrl: string, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'dabai-brain/0.4',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = sessionId || FALLBACK_SESSION;
  }
  return headers;
}

export function parseToolCallArgs(raw: string): { args: Record<string, unknown>; parseError?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { args: {} };
  try {
    const v = JSON.parse(trimmed) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return { args: v as Record<string, unknown> };
    }
    return {
      args: {},
      parseError: '工具参数必须为 JSON 对象（object），请重新生成合法参数',
    };
  } catch {
    return {
      args: {},
      parseError: '工具参数 JSON 解析失败（可能被截断或格式不合法），请重新生成完整合法的 JSON 参数',
    };
  }
}

async function mockStream(
  messages: WireMessage[],
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<{ content: string; toolCalls: ParsedToolCall[]; finishReason: string }> {
  const last = messages[messages.length - 1];
  const lastUserText = last?.role === 'user' ? extractTextFromWireContent(last.content) : '';
  if (last?.role === 'user' && /(几点|时间|日期)/.test(lastUserText)) {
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

export type LLMFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * 主对话模型流式调用（含 Tool Calling 流式组装、尾包无换行兼容与完整结束校验）
 */
export async function streamLLM(params: {
  messages: WireMessage[];
  tools: LLMToolSpec[];
  sessionId: string;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  fetcher?: LLMFetcher;
}): Promise<{ content: string; toolCalls: ParsedToolCall[]; finishReason: string }> {
  const { apiKey, baseUrl, model, allowKeylessLocal } = getLLMConfig();
  if (!apiKey && !allowKeylessLocal) return mockStream(params.messages, params.onDelta, params.signal);

  const fetcher = params.fetcher ?? fetch;
  const requestBody: Record<string, unknown> = {
    model,
    stream: true,
    messages: serializeWireMessages(params.messages),
  };
  // OpenAI / DeepSeek / Qwen 等接口要求 tools 非空；无工具时必须省略该字段以避免 HTTP 400
  if (params.tools.length > 0) {
    requestBody.tools = params.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  const res = await fetcher(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(apiKey, baseUrl, params.sessionId),
    signal: params.signal,
    body: JSON.stringify(requestBody),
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
  let reachedEof = false;

  const processLine = (raw: string) => {
    const line = raw.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') {
      sawDone = true;
      return;
    }

    let parsed: {
      error?: { message?: string } | string;
      choices?: Array<{
        delta?: {
          content?: string | null;
          tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string | null;
      }>;
    };
    try {
      parsed = JSON.parse(payload) as typeof parsed;
    } catch {
      return;
    }

    if (parsed.error) {
      const errDetail =
        typeof parsed.error === 'string'
          ? parsed.error
          : parsed.error.message || JSON.stringify(parsed.error);
      throw new Error(`上游模型流返回错误：${errDetail.slice(0, 200)}`);
    }

    const choice = parsed.choices?.[0];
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
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        buf += decoder.decode();
        if (buf.trim()) {
          for (const tailLine of buf.split('\n')) {
            processLine(tailLine);
          }
        }
        buf = '';
        break;
      }
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';

      for (const raw of lines) {
        processLine(raw);
      }
    }
  } finally {
    if (!reachedEof) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  if (!sawDone && !finishReason) throw new Error('上游流式响应异常中断（未收到完整结束标记）');

  const toolCalls = [...builders.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, b]) => Boolean(b.name))
    .map(([, b]) => {
      const { args, parseError } = parseToolCallArgs(b.rawArgs);
      return { ...b, args, ...(parseError ? { parseError } : {}) };
    });

  return { content, toolCalls, finishReason: finishReason ?? 'stop' };
}

/**
 * Alma 风格快小模型调用（后台专用：自动起标题、记忆提炼反思，不阻塞主对话）
 */
export async function callToolModel(systemPrompt: string, userPrompt: string): Promise<string | null> {
  const { apiKey, baseUrl, toolModel, allowKeylessLocal } = getLLMConfig();
  if (!apiKey && !allowKeylessLocal) return null;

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

/**
 * 模型设置连通性探测（支持云端 Bearer Key 与本机 Ollama 免密端点）
 */
export async function testLLMConnection(
  target: LLMConfig,
  fetcher: LLMFetcher = fetch,
): Promise<{ status: 200 | 400 | 502; result: ModelConnectionTestResult }> {
  if (!target.apiKey && !target.allowKeylessLocal) {
    return {
      status: 400,
      result: {
        ok: false,
        model: target.model,
        baseUrl: target.baseUrl,
        latencyMs: 0,
        error: '尚未填写 API Key，请先输入 API Key 后再测试连接（本地 Ollama 请使用 127.0.0.1 地址）',
      },
    };
  }

  const t0 = Date.now();
  try {
    const res = await fetcher(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(target.apiKey, target.baseUrl, 'dabai-model-test'),
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        model: target.model,
        stream: false,
        max_tokens: 16,
        messages: [{ role: 'user', content: '请仅回复 OK' }],
      }),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 180);
      return {
        status: 502,
        result: {
          ok: false,
          model: target.model,
          baseUrl: target.baseUrl,
          latencyMs,
          error: `上游接口返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`,
        },
      };
    }
    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const reply = data.choices?.[0]?.message?.content?.trim() || 'OK';
    return {
      status: 200,
      result: {
        ok: true,
        model: target.model,
        baseUrl: target.baseUrl,
        latencyMs,
        reply: reply.slice(0, 80),
      },
    };
  } catch (e) {
    return {
      status: 502,
      result: {
        ok: false,
        model: target.model,
        baseUrl: target.baseUrl,
        latencyMs: Date.now() - t0,
        error: e instanceof Error ? e.message : '无法连接模型接口',
      },
    };
  }
}
