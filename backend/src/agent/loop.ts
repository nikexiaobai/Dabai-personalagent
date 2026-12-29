import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/env.js';
import { ModelError, streamCompletion } from '../llm/client.js';
import { loadMemory } from '../memory/loader.js';
import { appendMessages } from '../store/jsonl.js';
import type { Confirmations } from '../tools/confirm.js';
import { executeTool, toolSpecs } from '../tools/index.js';
import type { ChatMessage, SseEvent, ToolCall, ToolExecutionResult } from '../types/index.js';
import { buildSystemPrompt } from './prompt.js';
import { TraceLogger, sanitizeArgsForTrace, truncateForTrace } from './trace.js';

const MAX_STEPS = 12;

export class AgentError extends Error {}

interface Turn {
  config: AppConfig;
  traceId: string;
  sessionId: string;
  message: string;
  history: ChatMessage[];
  confirmations: Confirmations;
  signal: AbortSignal;
  emit: (event: SseEvent) => Promise<void>;
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: randomUUID(), createdAt: new Date().toISOString(), role, content };
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function callTool(
  turn: Turn, call: ToolCall, args: Record<string, unknown> | null,
): Promise<ToolExecutionResult> {
  const { config, emit, signal, confirmations } = turn;
  const data = { callId: call.id, tool: call.name, args: args ?? {} };
  await emit({ type: 'tool_start', data });
  const spec = toolSpecs.find((item) => item.name === call.name);
  if (!spec) return { ok: false, output: '未知工具' };
  if (!args) return { ok: false, output: '工具参数必须是 JSON 对象' };

  let approved = false;
  if (spec.tier === 'confirm') {
    const timeoutMs = config.confirmTimeoutMs;
    const { id, decision } = confirmations.request(timeoutMs, signal);
    await emit({ type: 'confirm_request', data: { ...data, id, timeoutMs } });
    const result = await decision;
    signal.throwIfAborted();
    approved = result === 'approved';
    if (!approved) {
      return { ok: false, output: result === 'timeout' ? '确认超时，已自动拒绝' : '用户拒绝执行' };
    }
  }
  signal.throwIfAborted();
  return executeTool(config, spec.name, args, approved, signal);
}

export async function runTurn(turn: Turn): Promise<void> {
  const { config, sessionId, traceId, history, signal, emit } = turn;
  const trace = new TraceLogger(config.tracesDir, traceId, sessionId, config.llmApiKey);
  const startedAt = performance.now();
  let steps = 0;
  await trace.log({ event: 'turn_start', userText: truncateForTrace(turn.message, 1_000) });

  try {
    const { content, skills } = await loadMemory(config);
    const system = message('system', buildSystemPrompt(content, skills));
    const pending = [message('user', turn.message)];

    while (steps < MAX_STEPS) {
      signal.throwIfAborted();
      steps++;
      const modelStartedAt = performance.now();
      const reply = await streamCompletion(
        config, [system, ...history, ...pending], toolSpecs,
        (text) => emit({ type: 'delta', data: { text } }), signal,
      );
      await trace.log({
        event: 'llm_step',
        step: steps,
        durationMs: Math.round(performance.now() - modelStartedAt),
        model: config.llmModel,
        toolCallCount: reply.toolCalls.length,
        toolNames: reply.toolCalls.map((call) => call.name),
        contentChars: reply.content.length,
        contentPreview: truncateForTrace(reply.content, 400),
      });
      signal.throwIfAborted();
      const assistant = message('assistant', reply.content);
      pending.push(assistant);

      if (!reply.toolCalls.length) {
        // 只保存完整的一轮。前端收到 done 时就能读到完整历史。
        await appendMessages(config, sessionId, pending);
        break;
      }

      // 最后一步后无法再将结果交给模型，避免发起无后续的写操作。
      if (steps === MAX_STEPS) {
        throw new AgentError(`已达到 ${MAX_STEPS} 步上限，请缩小任务范围后重试。`);
      }
      assistant.toolCalls = reply.toolCalls;
      for (const call of reply.toolCalls) {
        signal.throwIfAborted();
        const args = parseArgs(call.arguments);
        const toolStartedAt = performance.now();
        const result = await callTool(turn, call, args);
        await trace.log({
          event: 'tool_call',
          step: steps,
          callId: call.id,
          tool: call.name,
          args: sanitizeArgsForTrace(args ?? {}),
          ok: result.ok,
          durationMs: Math.round(performance.now() - toolStartedAt),
          outputChars: result.output.length,
          output: truncateForTrace(result.output),
        });
        await emit({
          type: 'tool_result',
          data: { callId: call.id, tool: call.name, ...result },
        });
        pending.push({ ...message('tool', result.output), toolCallId: call.id, name: call.name });
      }
    }
  } catch (error) {
    await trace.log({
      event: 'turn_end',
      steps,
      durationMs: Math.round(performance.now() - startedAt),
      status: error instanceof AgentError ? 'max_steps' : 'error',
      error: error instanceof AgentError || error instanceof ModelError
        ? error.message
        : signal.aborted ? '客户端已断开' : '本轮执行失败',
    });
    throw error;
  }

  await trace.log({
    event: 'turn_end', steps, durationMs: Math.round(performance.now() - startedAt), status: 'done',
  });
  await emit({ type: 'done', data: { sessionId, steps, traceId } });
}
