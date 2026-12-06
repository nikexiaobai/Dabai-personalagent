import { randomUUID } from 'node:crypto';
import type { QueuedPrompt, ToolCallRecord } from '@dabai/shared';
import { buildMemoryPrompt } from '../memory/store.ts';
import type { ToolImageAttachment } from '../skills/types.ts';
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
    outer: while (true) {
      completedNaturally = false;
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
            sessionStore.updateMessage(msgId, '', 'done');
            completedNaturally = false;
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
            function: { name: t.name, arguments: t.rawArgs || JSON.stringify(t.args) },
          })),
        });

        const records: ToolCallRecord[] = [];
        const turnImages: ToolImageAttachment[] = [];
        let interruptedBySteer = false;

        for (const tc of llm.toolCalls) {
          if (active.abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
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

      const nextFollowUp = deps.takeQueue(id, 'follow_up', true);
      if (nextFollowUp.length > 0 && turn < MAX_TURNS) {
        injectQueued(nextFollowUp);
        continue outer;
      }
      break;
    }

    if (!completedNaturally && !active.abort.signal.aborted) {
      lastAssistantText = await runMaxTurnsWrapUp({
        sessionId: id,
        runId,
        token,
        active,
        wire,
        burnTurnScreenshots,
        deps,
      });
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
