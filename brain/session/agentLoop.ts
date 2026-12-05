import { randomUUID } from 'node:crypto';
import type { AgentProfile, QueuedPrompt, ToolCallRecord } from '@dabai/shared';
import { dispatchNotifications } from '../channels/dispatcher.ts';
import { buildMemoryPrompt } from '../memory/store.ts';
import { toolMap, tools } from '../skills/registry.ts';
import { normalizeToolOutput, type AgentTool, type ToolImageAttachment } from '../skills/types.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { DEFAULT_APPROVAL_TTL_MS, formatApprovalSummary, hashToolArgs } from '../vault/approval.ts';
import { assembleContextMessages, buildMultimodalUserWireMessage } from './context.ts';
import {
  buildVisionUserMessage,
  burnEphemeralVisionMessages,
  streamLLM,
  type ParsedToolCall,
  type WireMessage,
} from './llm.ts';
import { notifyScheduledFinish, runPostTurnTasks } from './postRun.ts';
import { isScreenControlTool, screenLease, ScreenLeasePreemptedError } from './screenLease.ts';
import {
  LOCK_HEARTBEAT_MS,
  MAX_TURNS,
  MAX_TURN_VISION_IMAGES,
  type ActiveRun,
  type AgentLoopDeps,
  type AgentLoopParams,
} from './types.ts';

function buildLocalControlGuidance(roleTools: AgentTool[]): string {
  const hasMacDesktop = roleTools.some((t) => t.name.startsWith('mcp__mac_desktop__'));
  const hasLocalBrowser = roleTools.some((t) => t.name.startsWith('mcp__local_browser__'));
  if (!hasMacDesktop && !hasLocalBrowser) return '';

  const lines = ['## 本机电脑与浏览器操控守则'];
  if (hasLocalBrowser) {
    lines.push(
      '- 网页类任务优先使用 `mcp__local_browser__*` 工具：先通过 `browser_snapshot` 读取页面无障碍树与元素引用再交互，必要时配合 `browser_take_screenshot` 核对画面。',
    );
  }
  if (hasMacDesktop) {
    lines.push(
      '- 桌面软件操控使用 `mcp__mac_desktop__*` 工具：先通过 `app` / `window` / `see` / `inspect_ui` 了解当前窗口与元素；调用 `app`（launch/open/switch/focus）、`click`、`type`、`press` 执行前台操作时请显式传 `foreground: true`（避免后台投递报 unconfirmed）；需要直接看屏幕画面时调用 `image` 并设置 `format: "data"`（建议 `max_dimension: 1280`）。',
      '- 连续点击或输入多个已知元素时可高效连贯执行，不必每点一下就重新 `inspect_ui`，在关键节点或操作完成后再检查界面确认最终结果。',
      '- 若工具提示缺少 macOS「辅助功能（Accessibility）」或「屏幕录制（Screen Recording）」权限，立即明确告知用户在「系统设置 → 隐私与安全性」勾选授权，不要盲目重试。',
    );
  }
  lines.push(
    '- 屏幕租约保护已开启：用户移动鼠标/敲击键盘或点击接管时，系统会立即原子暂停操控并焚毁本轮临时截图；收到系统提示「用户已归还屏幕控制权」后再从断点继续。',
    '- 严禁未经用户明确要求就执行删除重要文件、发送对外消息/邮件、支付转账或修改系统敏感设置等不可逆高风险动作。',
  );
  return lines.join('\n');
}

function buildSuperAgentRouterGuidance(roleTools: AgentTool[], isWorkerSession: boolean): string {
  if (isWorkerSession) {
    return [
      '## Super-Agent 后台 Worker 执行守则',
      '- 你当前运行在独立后台 Worker 会话中，专注按工单 Mandate 独立完成任务并给出清晰、结构化的交付总结。',
      '- 如遇到高危审批、缺少关键决策或无法继续的阻塞，请直接说明卡点与建议选项，系统会自动把该任务置顶提醒用户拍板。',
    ].join('\n');
  }
  if (!roleTools.some((t) => t.name === 'dispatch_task')) return '';
  return [
    '## Super-Agent 任务派发与待办守则（Router / Worker）',
    '- 当用户说“记个待办/提醒我以后做某事”时，调用 `create_task` 写入侧边栏与任务列表。',
    '- 当用户明确要求“后台去做/异步跑/并行处理多个调研或重任务/建个任务你去跑完告诉我”时，调用 `dispatch_task` 创建工单并立即拉起独立后台 Worker 并发执行（可在一轮内并发派发多个任务），主对话简洁确认已派单即可，无需卡住当前聊天。',
    '- 用户询问待办进度或后台任务成果时，调用 `list_tasks` 查看最新状态与交付摘要。',
  ].join('\n');
}

function suspendForL3Approval(params: {
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  agent: AgentProfile | null;
  msgId: string;
  text: string;
  tc: ParsedToolCall;
  records: ToolCallRecord[];
  deps: AgentLoopDeps;
}): void {
  const { sessionId, runId, token, active, agent, msgId, text, tc, records, deps } = params;
  const argsHash = hashToolArgs(tc.name, tc.args);
  const summary = formatApprovalSummary(tc.name, tc.args);
  const rec: ToolCallRecord = {
    id: tc.id,
    name: tc.name,
    riskTier: 'L3',
    args: tc.args,
    status: 'awaiting_approval',
  };
  records.push(rec);
  active.liveText.delete(msgId);
  sessionStore.updateMessage(msgId, text, 'done', records);

  const approval = sessionStore.createApproval({
    sessionId,
    agentId: agent?.id ?? 'dabai',
    messageId: msgId,
    toolCallId: tc.id,
    toolName: tc.name,
    riskTier: 'L3',
    args: tc.args,
    argsHash,
    summary,
    expiresAt: new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS).toISOString(),
  });

  sessionStore.checkpoint(sessionId, runId, 'awaiting_approval', token, `挂起等待 L3 审批：${tc.name}`, {
    kind: 'approval_suspended',
    approvalId: approval.id,
    toolCallId: tc.id,
    toolName: tc.name,
    riskTier: 'L3',
    argsHash,
  });
  sessionStore.releaseLock(sessionId, token, 'awaiting_approval');
  deps.clearActiveRun(sessionId);
  deps.onWorkerLifecycle?.(sessionId, {
    state: 'needs_human',
    reason: `等待你审批高危操作（L3）：${summary}`,
  });
  deps.pushSession(sessionId);
  deps.emitGlobal({
    type: 'approval_requested',
    approvalId: approval.id,
    agentId: agent?.id ?? 'dabai',
    agentName: agent?.name ?? '大白',
    avatar: agent?.avatar ?? 'dabai',
    sessionId,
    toolName: tc.name,
    summary,
    createdAt: approval.createdAt,
  });

  if (agent?.notifyChannels?.length) {
    void dispatchNotifications(agent.notifyChannels, {
      title: `${agent.name} 等待你审批（L3）`,
      body: `${summary}\n请打开 Dabai 确认是否放行该操作。`,
      eventType: 'approval_requested',
      agentId: agent.id,
      agentName: agent.name,
      sessionId,
      createdAt: approval.createdAt,
    });
  }
  deps.emitGlobal({ type: 'agents_changed' });
}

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
  const isWorkerSession = id.startsWith('worker-');
  const baseRolePrompt = agent?.systemPrompt || '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。';

  // 按角色工具白名单过滤能力（L4 Manifest 隔离）；Worker 禁止递归再派发子 Worker
  const allowedSet = agent?.allowedTools?.length ? new Set(agent.allowedTools) : null;
  const roleTools = (allowedSet ? tools.filter((t) => allowedSet.has(t.name)) : tools).filter(
    (t) => !(isWorkerSession && t.name === 'dispatch_task'),
  );
  const extraGuidance = [
    buildLocalControlGuidance(roleTools),
    buildSuperAgentRouterGuidance(roleTools, isWorkerSession),
  ].filter(Boolean);
  const rolePrompt = extraGuidance.length > 0 ? `${baseRolePrompt}\n\n${extraGuidance.join('\n\n')}` : baseRolePrompt;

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
          // 若此前已调用工具但本轮模型返回空文本，不把空消息落盘为最终答复，留给收尾汇报兜底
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
          const def = toolMap.get(tc.name);
          const permitted = Boolean(def && (!allowedSet || allowedSet.has(tc.name)));
          const riskTier = def?.riskTier ?? 'L0';

          // L3 高危操作闸门：持久化参数摘要审批单并零内存挂起会话（释放锁，重启不丢失）
          if (def && permitted && riskTier === 'L3') {
            suspendForL3Approval({
              sessionId: id,
              runId,
              token,
              active,
              agent,
              msgId,
              text,
              tc,
              records,
              deps,
            });
            return;
          }

          const rec: ToolCallRecord = { id: tc.id, name: tc.name, riskTier, args: tc.args, status: 'running' };
          records.push(rec);
          sessionStore.updateMessage(msgId, text, 'streaming', records);

          sessionStore.checkpoint(id, runId, 'running', token, `准备执行 ${tc.name} [${riskTier}]`, {
            kind: 'tool_intent',
            toolCallId: tc.id,
            toolName: tc.name,
            riskTier,
            args: tc.args,
          });
          deps.pushSession(id);

          const t0 = Date.now();
          const usesScreen = Boolean(def && permitted && isScreenControlTool(tc.name));
          try {
            if (!def) {
              rec.result = `未知工具：${tc.name}`;
              rec.status = 'error';
            } else if (!permitted) {
              rec.result = `当前角色无权调用工具：${tc.name}`;
              rec.status = 'error';
            } else if (usesScreen) {
              screenLease.acquire(id, agent?.name ?? '大白', () => {
                active.abort.abort();
              });
              screenLease.beginAgentAction(id);
              try {
                const out = normalizeToolOutput(
                  await def.execute(tc.args, { sessionId: id, agentId: agent?.id ?? 'dabai' }),
                );
                rec.result = out.text;
                if (out.images.length > 0) {
                  turnImages.push(...out.images);
                }
                rec.status = 'success';
              } finally {
                screenLease.endAgentAction(id);
              }
            } else {
              const out = normalizeToolOutput(
                await def.execute(tc.args, { sessionId: id, agentId: agent?.id ?? 'dabai' }),
              );
              rec.result = out.text;
              if (out.images.length > 0) {
                turnImages.push(...out.images);
              }
              rec.status = 'success';
            }
          } catch (e) {
            if (e instanceof ScreenLeasePreemptedError) {
              rec.status = 'error';
              rec.result = e.message;
              rec.durationMs = Date.now() - t0;
              sessionStore.updateMessage(msgId, text, 'done', records);
              throw e;
            }
            rec.status = 'error';
            rec.result = e instanceof Error ? e.message : '工具执行失败';
          }
          rec.durationMs = Date.now() - t0;

          if (screenLease.isPreemptedFor(id)) {
            sessionStore.updateMessage(msgId, text, 'done', records);
            throw new ScreenLeasePreemptedError(screenLease.getState().pauseReason || undefined);
          }

          sessionStore.updateMessage(msgId, text, 'streaming', records);
          wire.push({ role: 'tool', tool_call_id: tc.id, content: rec.result });

          sessionStore.checkpoint(id, runId, 'running', token, `完成工具 ${tc.name} (${rec.status})`, {
            kind: 'tool_result',
            toolCallId: tc.id,
            toolName: tc.name,
            status: rec.status,
            durationMs: rec.durationMs,
          });
          deps.pushSession(id);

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

    // 若达到单次最大工具轮次仍未输出总结，强制追加一轮纯文本收尾汇报，避免静默中断
    if (!completedNaturally && !active.abort.signal.aborted) {
      sessionStore.renewLock(id, deps.owner, token);
      wire.push({
        role: 'user',
        content: `[系统提示] 本轮已达到最大连续执行步数上限（${MAX_TURNS} 步）。请不再调用工具，直接用简洁中文向用户汇报目前已完成的进度和结果；如果任务尚未全部做完，说明还差哪一步，并提示用户回复「继续」即可接着执行。`,
      });
      const wrapMsgId = `m-a-${randomUUID().slice(0, 8)}`;
      sessionStore.addMessage(id, { id: wrapMsgId, role: 'assistant', content: '', status: 'streaming' });
      active.liveText.set(wrapMsgId, '');
      deps.pushSession(id);

      let wrapText = '';
      try {
        await streamLLM({
          messages: wire,
          tools: [],
          sessionId: id,
          signal: active.abort.signal,
          onDelta: (chunk) => {
            wrapText += chunk;
            active.liveText.set(wrapMsgId, wrapText);
            deps.emit(id, { type: 'delta', sessionId: id, messageId: wrapMsgId, text: chunk });
          },
        });
      } finally {
        burnTurnScreenshots();
      }
      lastAssistantText =
        wrapText.trim() || `本轮已执行满 ${MAX_TURNS} 步并暂停，回复「继续」我可以接着完成剩余操作。`;
      active.liveText.delete(wrapMsgId);
      sessionStore.updateMessage(wrapMsgId, lastAssistantText, 'done');
      sessionStore.checkpoint(id, runId, 'running', token, `达到步数上限 (${MAX_TURNS})，输出收尾汇报`);
      deps.pushSession(id);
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
    const preemptedByHuman = err instanceof ScreenLeasePreemptedError || screenLease.isPreemptedFor(id);
    if (preemptedByHuman) {
      const reason =
        screenLease.getState().pauseReason ||
        (err instanceof Error ? err.message : '检测到你接管了鼠标/键盘，已立即原子暂停电脑操控');
      for (const [msgId, partial] of active.liveText.entries()) {
        sessionStore.updateMessage(
          msgId,
          partial.trim() || '检测到你正在操作电脑，已立即暂停执行并销毁本轮临时截图。',
          'aborted',
        );
      }
      sessionStore.checkpoint(id, runId, 'waiting_screen_lease', token, `屏幕租约原子暂停：${reason.slice(0, 60)}`, {
        kind: 'screen_lease_preempted',
        reason,
      });
      sessionStore.releaseLock(id, token, 'waiting_screen_lease');
      deps.clearActiveRun(id);
      deps.onWorkerLifecycle?.(id, { state: 'needs_human', reason });
      screenLease.release(id, { preserveIfPaused: true });
      deps.pushSession(id);
      deps.emitGlobal({ type: 'agents_changed' });
      return;
    }

    const aborted = active.abort.signal.aborted;
    const errMsg = err instanceof Error ? err.message : '执行失败';

    for (const [msgId, partial] of active.liveText.entries()) {
      const final = aborted
        ? partial || '（已停止生成）'
        : `${partial}${partial ? '\n\n' : ''}[异常] ${errMsg}`;
      sessionStore.updateMessage(msgId, final, aborted ? 'aborted' : 'error');
    }
    if (aborted) deps.clearQueue(id);

    const status = aborted ? 'idle' : 'error';
    sessionStore.checkpoint(id, runId, status, token, aborted ? '手动停止' : errMsg.slice(0, 80));
    sessionStore.releaseLock(id, token, status);
    deps.clearActiveRun(id);
    deps.onWorkerLifecycle?.(id, aborted ? { state: 'aborted' } : { state: 'failed', reason: errMsg });
    if (!aborted) deps.emit(id, { type: 'error', sessionId: id, message: errMsg });
    deps.pushSession(id);
    deps.emitGlobal({ type: 'agents_changed' });
  } finally {
    burnTurnScreenshots();
    screenLease.release(id, { preserveIfPaused: true });
    clearInterval(heartbeat);
  }
}
