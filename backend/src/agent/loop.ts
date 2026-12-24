import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/env.js';
import type { LlmClient } from '../llm/client.js';
import type { MemoryLoader } from '../memory/loader.js';
import type { JsonlSessionStore } from '../store/jsonl.js';
import type { ToolRegistry } from '../tools/index.js';
import type { ChatMessage, SseEvent } from '../types/index.js';
import { buildSystemPrompt } from './prompt.js';

const MAX_STEPS = 12;

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { raw };
  }
}

export async function runAgentLoop(params: {
  sessionId: string;
  userText: string;
  config: AppConfig;
  store: JsonlSessionStore;
  memory: MemoryLoader;
  llm: LlmClient;
  tools: ToolRegistry;
  onEvent: (event: SseEvent) => Promise<void>;
  signal?: AbortSignal;
}): Promise<void> {
  const [loaded, memoryText, skills] = await Promise.all([
    params.store.loadSession(params.sessionId),
    params.memory.readMemory(),
    params.memory.listSkills(),
  ]);

  const systemMessage: ChatMessage = {
    id: `sys_${randomUUID().slice(0, 8)}`,
    role: 'system',
    content: buildSystemPrompt({
      memory: memoryText,
      skills,
      workspaceDir: params.config.workspaceDir,
    }),
    createdAt: new Date().toISOString(),
  };

  const userMessage: ChatMessage = {
    id: `msg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    role: 'user',
    content: params.userText,
    createdAt: new Date().toISOString(),
  };

  const history = loaded?.messages ?? [];
  const turnMessages: ChatMessage[] = [userMessage];
  const workingMessages: ChatMessage[] = [
    systemMessage,
    ...history,
    userMessage,
  ];

  let steps = 0;

  while (steps < MAX_STEPS) {
    steps += 1;

    const result = await params.llm.streamChat({
      messages: workingMessages,
      tools: params.tools.getSpecs(),
      onDelta: async (text) => {
        await params.onEvent({ type: 'delta', data: { text } });
      },
      signal: params.signal,
    });

    const assistantMessage: ChatMessage = {
      id: `msg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      role: 'assistant',
      content: result.content,
      toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
      createdAt: new Date().toISOString(),
    };
    workingMessages.push(assistantMessage);
    turnMessages.push(assistantMessage);

    if (result.toolCalls.length === 0) {
      await params.store.appendMessages(params.sessionId, turnMessages);
      await params.onEvent({
        type: 'done',
        data: { sessionId: params.sessionId, steps },
      });
      return;
    }

    for (const call of result.toolCalls) {
      const args = parseToolArgs(call.arguments);
      await params.onEvent({
        type: 'tool_start',
        data: { callId: call.id, tool: call.name, args },
      });

      const execResult = await params.tools.execute({
        callId: call.id,
        name: call.name,
        args,
        onEvent: params.onEvent,
        signal: params.signal,
      });

      await params.onEvent({
        type: 'tool_result',
        data: {
          callId: call.id,
          tool: call.name,
          ok: execResult.ok,
          output: execResult.output,
        },
      });

      const toolMessage: ChatMessage = {
        id: `msg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: execResult.output,
        createdAt: new Date().toISOString(),
      };
      workingMessages.push(toolMessage);
      turnMessages.push(toolMessage);
    }
  }

  const limitNotice: ChatMessage = {
    id: `msg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    role: 'assistant',
    content: `已达到单轮最大步数上限（MAX_STEPS=${MAX_STEPS}），本次执行已安全停止。`,
    createdAt: new Date().toISOString(),
  };
  turnMessages.push(limitNotice);
  await params.onEvent({ type: 'delta', data: { text: `\n\n${limitNotice.content}` } });
  await params.store.appendMessages(params.sessionId, turnMessages);
  await params.onEvent({
    type: 'done',
    data: { sessionId: params.sessionId, steps },
  });
}
