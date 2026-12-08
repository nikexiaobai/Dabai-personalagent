import { randomUUID } from 'node:crypto';
import type { QueuedPrompt, ToolCallRecord } from '@dabai/shared';
import { buildMemoryPrompt } from '../memory/store.ts';
import { toolMap } from '../tools/registry.ts';
import type { ToolImageAttachment } from '../tools/types.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { assembleContextMessages, buildMultimodalUserWireMessage } from './context.ts';
import {
  buildVisionUserMessage,
  burnEphemeralVisionMessages,
  streamLLM,
  type WireMessage,
} from '../llm/client.ts';
import { resolveRoleToolsAndPrompt } from './loopGuidance.ts';
import { executeSingleToolCall, handleLoopError, runMaxTurnsWrapUp } from './loopHelpers.ts';
import { notifyScheduledFinish, runPostTurnTasks } from './postRun.ts';
import { screenLease } from './screenLease.ts';
import {
  LOCK_HEARTBEAT_MS,
  MAX_TURNS,
  MAX_TURN_VISION_IMAGES,
  type AgentLoopDeps,
  type AgentLoopParams,
} from './types.ts';

export async function executeAgentLoop(params: AgentLoopParams, deps: AgentLoopDeps): Promise<void> {
  const {
    sessionId: id,
    runId,
    token,
    active,
    initialUserText,
    isFirstTurn,
    agent,
    notifyOnFinish,
    ephemeralContinuation,
    ephemeralImages,
  } = params;

  const detail = sessionStore.getDetail(id);
  const { allowedSet, roleTools, rolePrompt } = resolveRoleToolsAndPrompt(agent, id.startsWith('worker-'));

  const assembled = assembleContextMessages({
    rolePrompt,
    memoryPrompt: buildMemoryPrompt({ agentId: agent?.id ?? 'dabai' }),
    messages: detail?.messages ?? [],
    compactionSummary: detail?.compactionSummary,
    compactedUntilMsgId: detail?.compactedUntilMsgId,
  });
  const wire: WireMessage[] = assembled.wire;
  if (ephemeralContinuation) {
    if (ephemeralImages && ephemeralImages.length > 0) {
      wire.push(buildVisionUserMessage(ephemeralImages.slice(0, MAX_TURN_VISION_IMAGES), ephemeralContinuation));
    } else {
      wire.push({ role: 'user', content: ephemeralContinuation });
    }
  }

  let lastUserText = initialUserText;
  let lastAssistantText = '';

  const injectQueued = (items: QueuedPrompt[]) => {
    for (const q of items) {
      lastUserText = q.content;
      sessionStore.addMessage(id, {
        id: `m-${randomUUID().slice(0, 8)}`,
        role: 'user',
        content: q.content,
        deliveryMode: q.mode,
        attachments: q.attachments,
      });
      wire.push(buildMultimodalUserWireMessage(q.content, q.attachments));
      sessionStore.checkpoint(id, runId, 'running', token, `注入 ${q.mode} 指令`);
    }
    deps.pushSession(id);
  };

  const burnTurnScreenshots = () => {
    const burned = burnEphemeralVisionMessages(wire);
    if (burned > 0) screenLease.recordBurnedScreenshots(burned);
  };

  const heartbeat = setInterval(() => {
    sessionStore.renewLock(id, deps.owner, token);
  }, LOCK_HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    let turn = 0;
    let completedNaturally = false;
    let endedOnEmptyFollowTurn = false;
    outer: while (true) {
      completedNaturally = false;
      endedOnEmptyFollowTurn = false;
      while (turn < MAX_TURNS) {
        if (active.abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        turn += 1;
        sessionStore.renewLock(id, deps.owner, token);

        const msgId = `m-a-${randomUUID().slice(0, 8)}`;
        sessionStore.addMessage(id, { id: msgId, role: 'assistant', content: '', status: 'streaming' });
        active.liveText.set(msgId, '');
        deps.pushSession(id);

        let text = '';
        let llm: Awaited<ReturnType<typeof streamLLM>>;
        try {
          llm = await streamLLM({
            messages: wire,
            tools: roleTools,
            sessionId: id,
            signal: active.abort.signal,
            onDelta: (chunk) => {
              text += chunk;
              active.liveText.set(msgId, text);
              deps.emit(id, { type: 'delta', sessionId: id, messageId: msgId, text: chunk });
            },
          });
        } finally {
          // 屏幕租约「用后即焚」：大模型本轮读取完临时桌面/浏览器截图后立即销毁内存中的 base64
          burnTurnScreenshots();
        }

        if (llm.toolCalls.length === 0) {
          if (!text.trim() && turn > 1) {
            active.liveText.delete(msgId);
            sessionStore.deleteMessage(msgId);
            endedOnEmptyFollowTurn = true;
            deps.pushSession(id);
            break;
          }
          completedNaturally = true;
          lastAssistantText = text;
          active.liveText.delete(msgId);
          sessionStore.updateMessage(msgId, text, 'done');
          wire.push({ role: 'assistant', content: text });
          sessionStore.checkpoint(id, runId, 'running', token, `Turn ${turn} 落盘`);
          deps.pushSession(id);

          const steers = deps.takeQueue(id, 'steer');
          if (steers.length > 0) {
            completedNaturally = false;
            injectQueued(steers);
            continue;
          }
          break;
        }

        wire.push({
          role: 'assistant',
          content: text || null,
          tool_calls: llm.toolCalls.map((t) => ({
            id: t.id,
            type: 'function',
            function: { name: t.name, arguments: t.parseError ? '{}' : t.rawArgs || JSON.stringify(t.args) },
          })),
        });

        const records: ToolCallRecord[] = [];
        const turnImages: ToolImageAttachment[] = [];
        let interruptedBySteer = false;

        for (let tcIdx = 0; tcIdx < llm.toolCalls.length; tcIdx += 1) {
          if (active.abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const tc = llm.toolCalls[tcIdx];
          const { suspendedForL3 } = await executeSingleToolCall({
            sessionId: id,
            runId,
            token,
            active,
            agent,
            msgId,
            text,
            tc,
            allowedSet,
            records,
            turnImages,
            wire,
            deps,
          });
          if (suspendedForL3) return;

          const steers = deps.takeQueue(id, 'steer');
          if (steers.length > 0) {
            interruptedBySteer = true;
            // 补齐同批次尚未执行的剩余 tool_calls 回执，确保严格遵守 OpenAI/DeepSeek tool_call_id 配对协议
            for (let remIdx = tcIdx + 1; remIdx < llm.toolCalls.length; remIdx += 1) {
              const remTc = llm.toolCalls[remIdx];
              const remTier = toolMap.get(remTc.name)?.riskTier ?? 'L0';
              const skipNotice = '已跳过：用户发送了新的实时插话指令（steer）';
              records.push({
                id: remTc.id,
                name: remTc.name,
                riskTier: remTier,
                args: remTc.args,
                status: 'rejected',
                result: skipNotice,
              });
              wire.push({
                role: 'tool',
                tool_call_id: remTc.id,
                content: `[${skipNotice}，请优先响应用户紧随其后的最新指令]`,
              });
            }
            active.liveText.delete(msgId);
            sessionStore.updateMessage(msgId, text, 'done', records);
            injectQueued(steers);
            break;
          }
        }

        if (!interruptedBySteer && turnImages.length > 0) {
          burnTurnScreenshots();
          wire.push(buildVisionUserMessage(turnImages.slice(-MAX_TURN_VISION_IMAGES)));
        }

        active.liveText.delete(msgId);
        sessionStore.updateMessage(msgId, text, 'done', records);
        deps.pushSession(id);
      }

      // 必须在确认 turn < MAX_TURNS 后再消费 follow_up 队列，防止在达到步数上限时将用户排队消息弹出丢失
      if (turn < MAX_TURNS) {
        const nextFollowUp = deps.takeQueue(id, 'follow_up', true);
        if (nextFollowUp.length > 0) {
          injectQueued(nextFollowUp);
          continue outer;
        }
      }
      break;
    }

    const hitMaxTurns = !completedNaturally && !endedOnEmptyFollowTurn && turn >= MAX_TURNS;
    if ((hitMaxTurns || endedOnEmptyFollowTurn) && !active.abort.signal.aborted) {
      lastAssistantText = await runMaxTurnsWrapUp({
        sessionId: id,
        runId,
        token,
        active,
        wire,
        reachedLimit: hitMaxTurns,
        burnTurnScreenshots,
        deps,
      });
    }

    // 若收尾阶段又有新入队的 steer / follow_up，落盘保留为用户消息并提示，绝不静默丢弃或跨轮残留
    const leftoverPrompts = [...deps.takeQueue(id, 'steer'), ...deps.takeQueue(id, 'follow_up')];
    if (leftoverPrompts.length > 0) {
      injectQueued(leftoverPrompts);
    }

    sessionStore.checkpoint(id, runId, 'completed', token, '运行完成并释放写锁');
    sessionStore.releaseLock(id, token, 'completed');
    deps.clearActiveRun(id);
    deps.onWorkerLifecycle?.(id, { state: 'done', summary: lastAssistantText });
    deps.pushSession(id);

    if (notifyOnFinish) {
      notifyScheduledFinish({
        sessionId: id,
        agent,
        lastAssistantText,
        hasActiveViewer: deps.hasSessionViewer(id),
        emitGlobal: deps.emitGlobal,
      });
    }
    deps.emitGlobal({ type: 'agents_changed' });

    void runPostTurnTasks({
      sessionId: id,
      isFirstTurn,
      initialUserText,
      lastUserText,
      lastAssistantText,
      isScheduled: notifyOnFinish,
      agentId: agent?.id ?? 'dabai',
      pushSession: deps.pushSession,
    });
  } catch (err) {
    burnTurnScreenshots();
    handleLoopError({ err, sessionId: id, runId, token, active, deps });
  } finally {
    burnTurnScreenshots();
    screenLease.release(id, { preserveIfPaused: true });
    clearInterval(heartbeat);
  }
}
