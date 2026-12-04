import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  Message,
  QueuedPrompt,
  ToolExecutionRecord,
} from '@dabai/shared';
import type { SkillRegistry } from '../skills/registry.ts';
import type { SessionStore } from '../storage/sessionStore.ts';
import { streamLLMCompletion, type LLMWireMessage } from './llmStream.ts';

const SYSTEM_PROMPT = [
  '你是 Dabai（大白），一个简洁、可靠、务实的个人 AI 助手。',
  '回答清晰直接，不啰嗦。',
  '当你需要了解当前时间、项目目录结构或读取工作区文件时，优先调用可用工具获取真实信息，不要凭空猜测。',
].join('\n');

const MAX_TURNS_PER_RUN = 10;

export interface AgentLoopParams {
  sessionId: string;
  runId: string;
  fencingToken: number;
  ownerId: string;
  store: SessionStore;
  skills: SkillRegistry;
  signal: AbortSignal;
  emit: (event: AgentEvent) => void;
  consumeSteering: () => QueuedPrompt[];
  consumeNextFollowUp: () => QueuedPrompt | null;
}

function buildInitialWireMessages(history: Message[]): LLMWireMessage[] {
  const wire: LLMWireMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];
  for (const m of history) {
    if (!m.content && (!m.toolCalls || m.toolCalls.length === 0)) continue;
    wire.push({ role: m.role, content: m.content });
  }
  return wire;
}

/**
 * Pi 核心双循环（Inner Loop: Turn/Tool/Steer + Outer Loop: Follow-Up）
 */
export async function runPiAgentLoop(params: AgentLoopParams): Promise<{ finishReason: string }> {
  const {
    sessionId,
    runId,
    fencingToken,
    ownerId,
    store,
    skills,
    signal,
    emit,
    consumeSteering,
    consumeNextFollowUp,
  } = params;

  const detail = store.getSessionDetail(sessionId);
  if (!detail) {
    throw new Error(`会话不存在：${sessionId}`);
  }

  const wireMessages = buildInitialWireMessages(detail.messages);
  const availableTools = skills.list();
  let turn = 0;
  let lastFinishReason = 'stop';

  const injectUserQueuedMessages = (items: QueuedPrompt[]) => {
    for (const item of items) {
      const userMsg = store.insertMessage(sessionId, {
        id: `m-${randomUUID().slice(0, 8)}`,
        role: 'user',
        content: item.content,
        status: 'done',
        deliveryMode: item.mode,
      });
      wireMessages.push({ role: 'user', content: item.content });
      emit({ type: 'message_created', sessionId, message: userMsg });

      const cp = store.appendCheckpoint({
        sessionId,
        runId,
        state: 'running',
        fencingToken,
        summary:
          item.mode === 'steer'
            ? `步边界注入 Steer 纠偏指令`
            : `上轮收敛后拉起 Follow-up 排队任务`,
        payload: { messageId: userMsg.id, mode: item.mode },
      });
      emit({ type: 'checkpoint', sessionId, checkpoint: cp });
    }
  };

  // Outer loop: 等当前目标全部收敛后，继续消费 follow_up 队列
  outer: while (true) {
    // Inner loop: 持续推进 LLM -> Tool -> Steer 纠偏循环
    while (turn < MAX_TURNS_PER_RUN) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      turn += 1;
      store.renewLock(sessionId, ownerId, fencingToken);
      emit({ type: 'turn_start', sessionId, runId, turn });

      const assistantMsgId = `m-a-${randomUUID().slice(0, 8)}`;
      const assistantMessage = store.insertMessage(sessionId, {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });
      emit({ type: 'message_created', sessionId, message: assistantMessage });

      let streamedText = '';
      const executedTools: ToolExecutionRecord[] = [];

      const llmResult = await streamLLMCompletion({
        messages: wireMessages,
        tools: availableTools,
        sessionId,
        signal,
        onDelta: (chunk) => {
          streamedText += chunk;
          emit({
            type: 'message_delta',
            sessionId,
            messageId: assistantMsgId,
            text: chunk,
          });
        },
      });

      lastFinishReason = llmResult.finishReason;

      // 没有工具调用：本轮回复落盘，检查是否有运行中 Steer 插话
      if (llmResult.toolCalls.length === 0) {
        const finalMsg: Message = {
          ...assistantMessage,
          content: streamedText,
          status: 'done',
        };
        store.updateMessage(assistantMsgId, { content: streamedText, status: 'done' });
        wireMessages.push({ role: 'assistant', content: streamedText });
        emit({ type: 'message_end', sessionId, message: finalMsg });

        const cp = store.appendCheckpoint({
          sessionId,
          runId,
          state: 'running',
          fencingToken,
          summary: `Turn ${turn} 流式结束校验通过并落盘`,
          payload: { messageId: assistantMsgId, finishReason: llmResult.finishReason },
        });
        emit({ type: 'checkpoint', sessionId, checkpoint: cp });

        const steering = consumeSteering();
        if (steering.length > 0) {
          injectUserQueuedMessages(steering);
          continue;
        }
        break;
      }

      // 模型发起了工具调用：先记录 assistant tool_calls 到上下文
      wireMessages.push({
        role: 'assistant',
        content: streamedText || null,
        tool_calls: llmResult.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.argumentsRaw || JSON.stringify(tc.args),
          },
        })),
      });

      let steeredMidBatch = false;

      for (const tc of llmResult.toolCalls) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const toolDef = skills.get(tc.name);
        const record: ToolExecutionRecord = {
          id: tc.id,
          name: tc.name,
          riskTier: toolDef?.riskTier ?? 'L0',
          args: tc.args,
          status: 'running',
        };
        executedTools.push(record);
        store.updateMessage(assistantMsgId, {
          content: streamedText,
          toolCalls: [...executedTools],
        });
        emit({ type: 'tool_start', sessionId, messageId: assistantMsgId, tool: { ...record } });

        const startedAt = Date.now();
        let toolOutput: string;
        if (!toolDef) {
          record.status = 'error';
          toolOutput = `未找到已注册工具：${tc.name}`;
        } else {
          try {
            toolOutput = await toolDef.execute(tc.args, signal);
            record.status = 'success';
          } catch (err) {
            record.status = 'error';
            toolOutput = err instanceof Error ? err.message : '工具执行失败';
          }
        }
        record.durationMs = Date.now() - startedAt;
        record.result = toolOutput;

        store.updateMessage(assistantMsgId, {
          content: streamedText,
          toolCalls: [...executedTools],
        });
        emit({ type: 'tool_end', sessionId, messageId: assistantMsgId, tool: { ...record } });

        wireMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: toolOutput,
        });

        const cp = store.appendCheckpoint({
          sessionId,
          runId,
          state: 'running',
          fencingToken,
          summary: `执行工具 ${tc.name} (${record.status}, ${record.durationMs}ms)`,
          payload: { toolCallId: tc.id, name: tc.name, status: record.status },
        });
        emit({ type: 'checkpoint', sessionId, checkpoint: cp });

        // Pi 核心机制：每次工具执行完成后立刻检查 Steering 队列，如有纠偏则跳过本批剩余工具
        const steering = consumeSteering();
        if (steering.length > 0) {
          store.updateMessage(assistantMsgId, {
            content: streamedText,
            status: 'done',
            toolCalls: [...executedTools],
          });
          emit({
            type: 'message_end',
            sessionId,
            message: {
              ...assistantMessage,
              content: streamedText,
              status: 'done',
              toolCalls: [...executedTools],
            },
          });
          injectUserQueuedMessages(steering);
          steeredMidBatch = true;
          break;
        }
      }

      if (!steeredMidBatch) {
        store.updateMessage(assistantMsgId, {
          content: streamedText,
          status: 'done',
          toolCalls: [...executedTools],
        });
        emit({
          type: 'message_end',
          sessionId,
          message: {
            ...assistantMessage,
            content: streamedText,
            status: 'done',
            toolCalls: [...executedTools],
          },
        });
      }
    }

    // Inner loop 结束，检查外层 Follow-up 队列
    const nextFollowUp = consumeNextFollowUp();
    if (nextFollowUp && turn < MAX_TURNS_PER_RUN) {
      injectUserQueuedMessages([nextFollowUp]);
      continue outer;
    }

    break;
  }

  return { finishReason: lastFinishReason };
}
