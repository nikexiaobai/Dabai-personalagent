import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  AgentProfile,
  ApprovalRequest,
  DeliveryMode,
  GlobalEvent,
  PromptMode,
  QueuedPrompt,
  SessionDetail,
  ToolCallRecord,
  UpsertAgentRequest,
} from '@dabai/shared';
import { dispatchNotifications } from '../channels/dispatcher.ts';
import { generateSmartTitle, reflectAfterTurn } from '../memory/reflect.ts';
import { buildMemoryPrompt, ensureMemoryStore } from '../memory/store.ts';
import { getSandboxProvider } from '../skills/providers/sandbox.ts';
import { toolMap, tools } from '../skills/registry.ts';
import { normalizeToolOutput, type AgentTool, type ToolImageAttachment } from '../skills/types.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import {
  DEFAULT_APPROVAL_TTL_MS,
  formatApprovalSummary,
  hashToolArgs,
  verifyApprovalForExecution,
} from '../vault/approval.ts';
import { assembleContextMessages, compactSessionIfNeeded } from './context.ts';
import {
  buildVisionUserMessage,
  compactOlderVisionMessages,
  streamLLM,
  type WireMessage,
} from './llm.ts';

const MAX_TURNS = 24;
const MAX_TURN_VISION_IMAGES = 2;
const LOCK_HEARTBEAT_MS = 20_000;
const SANDBOX_IDLE_PAUSE_MS = 5 * 60_000;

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
    '- 严禁未经用户明确要求就执行删除重要文件、发送对外消息/邮件、支付转账或修改系统敏感设置等不可逆高风险动作。',
  );
  return lines.join('\n');
}

interface ActiveRun {
  runId: string;
  token: number;
  abort: AbortController;
  liveText: Map<string, string>;
}

/**
 * Pi Durable 运行时（支持主力大白 + 自定义专项角色 + 定时主动触发 + 全局提醒广播）
 */
class SessionRuntime {
  private readonly owner = `brain-${process.pid}`;
  private readonly listeners = new Map<string, Set<(e: AgentEvent) => void>>();
  private readonly globalListeners = new Set<(e: GlobalEvent) => void>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, QueuedPrompt[]>();
  private readonly pausedSandboxes = new Set<string>();

  constructor() {
    ensureMemoryStore();
    sessionStore.ensureDefaultAgents();
    const recovered = sessionStore.recoverOnStartup();
    if (recovered > 0) console.log(`[dabai-brain] 启动恢复了 ${recovered} 个中断会话`);
    sessionStore.ensureDefault();
  }

  // ---------- 角色管理 ----------
  listAgents = () => sessionStore.listAgents();
  getAgent = (id: string) => sessionStore.getAgent(id);

  createAgent(req: UpsertAgentRequest): AgentProfile {
    const agent = sessionStore.createAgent(req);
    this.emitGlobal({ type: 'agents_changed' });
    return agent;
  }

  updateAgent(id: string, req: Partial<UpsertAgentRequest>): AgentProfile | null {
    const agent = sessionStore.updateAgent(id, req);
    if (agent) this.emitGlobal({ type: 'agents_changed' });
    return agent;
  }

  deleteAgent(id: string): boolean {
    const res = sessionStore.deleteAgent(id);
    if (!res.deleted) return false;
    if (res.sessionId) {
      this.abort(res.sessionId);
      const sandboxId = sessionStore.getSandboxId(res.sessionId);
      if (sandboxId) {
        this.pausedSandboxes.delete(sandboxId);
        const provider = getSandboxProvider();
        if (provider) void provider.destroy(sandboxId);
      }
      this.queues.delete(res.sessionId);
      this.listeners.delete(res.sessionId);
    }
    this.emitGlobal({ type: 'agents_changed' });
    return true;
  }

  markAgentRead(id: string): void {
    sessionStore.clearAgentUnread(id);
    this.emitGlobal({ type: 'agents_changed' });
  }

  /**
   * 主动触发专项角色（定时调度到达时间 或 用户点击「立即试跑一次」）
   */
  triggerAgent(agentId: string, triggerMode: 'scheduled' | 'manual' = 'scheduled') {
    const agent = sessionStore.getAgent(agentId);
    if (!agent || !agent.sessionId) {
      throw new Error(`未找到可触发的专项角色：${agentId}`);
    }
    const promptText =
      agent.schedule?.prompt?.trim() ||
      `请按你的角色职责（${agent.tagline || agent.name}）主动给我发一条最新提醒。`;

    if (triggerMode === 'scheduled') {
      sessionStore.markAgentTriggered(agentId, new Date().toISOString());
    }

    return this.startRun(agent.sessionId, promptText, 'scheduled', true);
  }

  // ---------- 会话管理 ----------
  list = (agentId?: string) => sessionStore.list(agentId);
  create = (title?: string) => sessionStore.create(title?.trim() || '新对话', undefined, 'dabai');

  remove(id: string): boolean {
    this.abort(id);
    const sandboxId = sessionStore.getSandboxId(id);
    if (sandboxId) {
      this.pausedSandboxes.delete(sandboxId);
      const provider = getSandboxProvider();
      if (provider) void provider.destroy(sandboxId);
    }
    this.queues.delete(id);
    this.listeners.delete(id);
    return sessionStore.remove(id);
  }

  getDetail(id: string): SessionDetail | null {
    const detail = sessionStore.getDetail(id, [...(this.queues.get(id) ?? [])]);
    const active = this.runs.get(id);
    if (detail && active) {
      detail.messages = detail.messages.map((m) =>
        active.liveText.has(m.id) ? { ...m, content: active.liveText.get(m.id)! } : m,
      );
    }
    return detail;
  }

  subscribe(id: string, fn: (e: AgentEvent) => void): () => void {
    const set = this.listeners.get(id) ?? new Set();
    set.add(fn);
    this.listeners.set(id, set);

    const snap = this.getDetail(id);
    if (snap) fn({ type: 'session', session: snap });

    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(id);
    };
  }

  subscribeGlobal(fn: (e: GlobalEvent) => void): () => void {
    this.globalListeners.add(fn);
    return () => {
      this.globalListeners.delete(fn);
    };
  }

  abort(id: string): boolean {
    const run = this.runs.get(id);
    if (run) {
      run.abort.abort();
      return true;
    }
    const pending = sessionStore.getPendingApprovalForSession(id);
    if (pending) {
      sessionStore.resolveApproval(pending.id, 'rejected', '用户中止待审批任务');
      const msg = sessionStore.getMessage(pending.messageId);
      if (msg?.toolCalls) {
        const nextTools = msg.toolCalls.map((t) =>
          t.id === pending.toolCallId
            ? { ...t, status: 'rejected' as const, result: '用户已取消该高危操作' }
            : t,
        );
        sessionStore.updateMessage(msg.id, msg.content, 'done', nextTools);
      }
      sessionStore.releaseLock(id, sessionStore.getDetail(id)?.fencingToken ?? 0, 'idle');
      this.pushSession(id);
      this.emitGlobal({ type: 'agents_changed' });
      return true;
    }
    return false;
  }

  // ---------- L3 高危审批 ----------
  listPendingApprovals = () => sessionStore.listPendingApprovals();

  async resolveApproval(
    approvalId: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<{ approval: ApprovalRequest; resumed: boolean }> {
    const existing = sessionStore.getApproval(approvalId);
    if (!existing) throw new Error('审批单不存在');

    const sessionId = existing.sessionId;
    const token = sessionStore.acquireLock(sessionId, this.owner);
    if (token === null) throw new Error('当前会话正忙，请稍后再试');

    const fresh = sessionStore.getApproval(approvalId);
    if (!fresh) {
      sessionStore.releaseLock(sessionId, token, 'idle');
      throw new Error('审批单不存在');
    }

    const agent = sessionStore.getAgent(fresh.agentId);
    const updateOriginalToolCall = (patch: Partial<ToolCallRecord>) => {
      const msg = sessionStore.getMessage(fresh.messageId);
      if (!msg) return;
      const nextTools = (msg.toolCalls ?? []).map((t) =>
        t.id === fresh.toolCallId ? { ...t, ...patch } : t,
      );
      sessionStore.updateMessage(msg.id, msg.content, 'done', nextTools);
    };

    if (decision === 'reject') {
      const rejectNote = note?.trim() || '用户拒绝执行';
      const resolved = sessionStore.resolveApproval(approvalId, 'rejected', rejectNote);
      if (!resolved) {
        sessionStore.releaseLock(sessionId, token, 'idle');
        throw new Error('审批单已处理或已过期');
      }
      updateOriginalToolCall({ status: 'rejected', result: `用户已拒绝该高危操作：${rejectNote}` });
      const runId = `apr-rej-${randomUUID().slice(0, 8)}`;
      sessionStore.checkpoint(sessionId, runId, 'running', token, `用户拒绝高危工具 ${fresh.toolName}`, {
        kind: 'approval_rejected',
        approvalId,
        toolName: fresh.toolName,
      });

      const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
      this.runs.set(sessionId, active);
      this.pushSession(sessionId);
      this.emitGlobal({ type: 'agents_changed' });

      const resumePrompt = `[系统回执] 用户拒绝了你发起的 L3 高危工具 ${fresh.toolName}（原因：${rejectNote}）。请尊重用户决定，不要重试该操作，向用户简洁确认或提供替代建议。`;
      void this.runLoop(sessionId, runId, token, active, resumePrompt, false, agent, false, resumePrompt);
      return { approval: sessionStore.getApproval(approvalId)!, resumed: true };
    }

    // 批准前强校验：未过期 + SHA-256 参数摘要一致 + 实时角色权限重算
    const check = verifyApprovalForExecution(fresh, agent, toolMap);
    if (!check.ok) {
      sessionStore.resolveApproval(approvalId, check.expired ? 'expired' : 'rejected', check.reason);
      updateOriginalToolCall({ status: 'error', result: check.reason });
      sessionStore.releaseLock(sessionId, token, 'idle');
      this.pushSession(sessionId);
      this.emitGlobal({ type: 'agents_changed' });
      throw new Error(check.reason || '审批校验未通过');
    }

    const resolved = sessionStore.resolveApproval(approvalId, 'approved', note?.trim() || '用户已批准');
    if (!resolved) {
      sessionStore.releaseLock(sessionId, token, 'idle');
      throw new Error('审批单已处理或已过期');
    }

    const runId = `apr-run-${randomUUID().slice(0, 8)}`;
    const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
    this.runs.set(sessionId, active);
    this.pushSession(sessionId);
    this.emitGlobal({ type: 'agents_changed' });

    void this.executeApprovedAndResume(sessionId, runId, token, active, fresh, agent);
    return { approval: sessionStore.getApproval(approvalId)!, resumed: true };
  }

  private async executeApprovedAndResume(
    sessionId: string,
    runId: string,
    token: number,
    active: ActiveRun,
    approval: ApprovalRequest,
    agent: AgentProfile | null,
  ): Promise<void> {
    const updateOriginalToolCall = (patch: Partial<ToolCallRecord>) => {
      const msg = sessionStore.getMessage(approval.messageId);
      if (!msg) return;
      const nextTools = (msg.toolCalls ?? []).map((t) =>
        t.id === approval.toolCallId ? { ...t, ...patch } : t,
      );
      sessionStore.updateMessage(msg.id, msg.content, 'done', nextTools);
    };

    const def = toolMap.get(approval.toolName);
    updateOriginalToolCall({ status: 'running' });
    sessionStore.checkpoint(sessionId, runId, 'running', token, `审批通过，执行 ${approval.toolName} [L3]`, {
      kind: 'tool_intent',
      approvalId: approval.id,
      toolCallId: approval.toolCallId,
      toolName: approval.toolName,
      riskTier: approval.riskTier,
      argsHash: approval.argsHash,
    });
    this.pushSession(sessionId);

    const t0 = Date.now();
    let status: 'success' | 'error' = 'success';
    let resultText = '';
    let resultImages: ToolImageAttachment[] = [];
    try {
      if (!def) throw new Error(`工具 ${approval.toolName} 不存在`);
      const out = normalizeToolOutput(await def.execute(approval.args, { sessionId, agentId: agent?.id ?? 'dabai' }));
      resultText = out.text;
      resultImages = out.images.slice(0, MAX_TURN_VISION_IMAGES);
    } catch (e) {
      status = 'error';
      resultText = e instanceof Error ? e.message : '高危工具执行失败';
    }
    const durationMs = Date.now() - t0;

    updateOriginalToolCall({ status, result: resultText, durationMs });
    sessionStore.checkpoint(sessionId, runId, 'running', token, `完成已审批工具 ${approval.toolName} (${status})`, {
      kind: 'tool_result',
      approvalId: approval.id,
      toolCallId: approval.toolCallId,
      toolName: approval.toolName,
      status,
      durationMs,
    });
    this.pushSession(sessionId);

    const resumePrompt = `[系统回执] 你发起的 L3 高危工具 ${approval.toolName} 已获用户批准并执行完毕（状态：${status}），结果：${resultText}。请向用户简洁汇报结果或继续后续步骤。`;
    await this.runLoop(sessionId, runId, token, active, resumePrompt, false, agent, false, resumePrompt, resultImages);
  }

  prompt(id: string, rawContent: string, mode?: PromptMode, requestId?: string) {
    const content = rawContent.trim();
    if (!content) throw new Error('消息不能为空');
    if (sessionStore.getPendingApprovalForSession(id)) {
      throw new Error('当前有待审批的高危操作，请先在对话中批准或拒绝后再发送新消息');
    }

    if (requestId) {
      const cached = sessionStore.getIdempotent<{ accepted: boolean; delivery: string; deduplicated?: boolean }>(requestId);
      if (cached) return { ...cached, deduplicated: true };
    }

    if (this.runs.has(id)) {
      const delivery: PromptMode = mode ?? 'steer';
      const item: QueuedPrompt = { id: `q-${randomUUID().slice(0, 8)}`, mode: delivery, content };
      this.queues.set(id, [...(this.queues.get(id) ?? []), item]);
      this.pushSession(id);
      const res = { accepted: true, delivery };
      if (requestId) sessionStore.saveIdempotent(requestId, id, res);
      return res;
    }

    const res = this.startRun(id, content, 'prompt', false, requestId);
    if (requestId) sessionStore.saveIdempotent(requestId, id, res);
    return res;
  }

  private startRun(
    id: string,
    content: string,
    deliveryMode: DeliveryMode,
    notifyOnFinish: boolean,
    requestId?: string,
  ) {
    const token = sessionStore.acquireLock(id, this.owner);
    if (token === null) throw new Error('当前会话正忙，请稍后再试');

    const detail = sessionStore.getDetail(id);
    const agent = sessionStore.getAgent(detail?.agentId || 'dabai');
    const isDefaultAgent = !agent || agent.isDefault;
    const isFirstTurn = Boolean(isDefaultAgent && detail && detail.messages.length === 0);

    if (isFirstTurn && detail?.title === '新对话') {
      sessionStore.setTitle(id, content.slice(0, 18));
    }

    sessionStore.addMessage(id, { id: `m-${randomUUID().slice(0, 8)}`, role: 'user', content, deliveryMode });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(id, runId, 'running', token, deliveryMode === 'scheduled' ? '定时主动触发执行' : '启动 Pi Agent Loop', {
      requestId,
      agentId: agent?.id ?? 'dabai',
    });

    const active: ActiveRun = { runId, token, abort: new AbortController(), liveText: new Map() };
    this.runs.set(id, active);
    if (detail?.sandboxId) this.pausedSandboxes.delete(detail.sandboxId);
    this.pushSession(id);
    this.emitGlobal({ type: 'agents_changed' });

    void this.runLoop(id, runId, token, active, content, isFirstTurn, agent, notifyOnFinish);
    return { accepted: true, delivery: deliveryMode };
  }

  /**
   * 定时巡检空闲沙箱：会话无活跃执行且超过阈值后调用 provider.pause 释放资源
   */
  async reapIdleSandboxes(idleMs = SANDBOX_IDLE_PAUSE_MS): Promise<number> {
    const provider = getSandboxProvider();
    if (!provider) return 0;

    const now = Date.now();
    let pausedCount = 0;
    for (const item of sessionStore.listBoundSandboxes()) {
      if (this.runs.has(item.id) || item.status === 'running') continue;
      if (this.pausedSandboxes.has(item.sandboxId)) continue;
      const updatedMs = Date.parse(item.updatedAt);
      if (Number.isFinite(updatedMs) && now - updatedMs >= idleMs) {
        this.pausedSandboxes.add(item.sandboxId);
        try {
          await provider.pause(item.sandboxId);
          pausedCount += 1;
        } catch {
          this.pausedSandboxes.delete(item.sandboxId);
        }
      }
    }
    return pausedCount;
  }

  /**
   * 进程优雅停机：中止活跃会话、释放 SQLite 写锁、暂停活跃沙箱并关闭数据库
   */
  async shutdown(): Promise<void> {
    for (const [id, run] of this.runs.entries()) {
      run.abort.abort();
      for (const [msgId, partial] of run.liveText.entries()) {
        sessionStore.updateMessage(msgId, partial || '（服务正在重启，已安全中止）', 'aborted');
      }
      sessionStore.checkpoint(id, run.runId, 'idle', run.token, '进程优雅停机并释放写锁');
      sessionStore.releaseLock(id, run.token, 'idle');
    }
    this.runs.clear();
    this.queues.clear();

    const provider = getSandboxProvider();
    if (provider) {
      const activeSandboxes = sessionStore
        .listBoundSandboxes()
        .filter((s) => !this.pausedSandboxes.has(s.sandboxId));
      await Promise.allSettled(activeSandboxes.map((s) => provider.pause(s.sandboxId)));
    }
    sessionStore.close();
  }

  private emit(id: string, event: AgentEvent) {
    for (const fn of this.listeners.get(id) ?? []) fn(event);
  }

  private emitGlobal(event: GlobalEvent) {
    for (const fn of this.globalListeners) fn(event);
  }

  private pushSession(id: string) {
    const detail = this.getDetail(id);
    if (detail) this.emit(id, { type: 'session', session: detail });
  }

  private takeQueue(id: string, mode: PromptMode, onlyFirst = false): QueuedPrompt[] {
    const q = this.queues.get(id) ?? [];
    const picked: QueuedPrompt[] = [];
    const rest: QueuedPrompt[] = [];
    for (const item of q) {
      if (item.mode === mode && (!onlyFirst || picked.length === 0)) picked.push(item);
      else rest.push(item);
    }
    if (picked.length > 0) {
      if (rest.length) this.queues.set(id, rest);
      else this.queues.delete(id);
    }
    return picked;
  }

  private async runLoop(
    id: string,
    runId: string,
    token: number,
    active: ActiveRun,
    initialUserText: string,
    isFirstTurn: boolean,
    agent: AgentProfile | null,
    notifyOnFinish: boolean,
    ephemeralContinuation?: string,
    ephemeralImages?: ToolImageAttachment[],
  ) {
    const detail = sessionStore.getDetail(id);
    const baseRolePrompt = agent?.systemPrompt || '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。';

    // 按角色工具白名单过滤能力（L4 Manifest 隔离）
    const allowedSet = agent?.allowedTools?.length ? new Set(agent.allowedTools) : null;
    const roleTools = allowedSet ? tools.filter((t) => allowedSet.has(t.name)) : tools;
    const localControlGuidance = buildLocalControlGuidance(roleTools);
    const rolePrompt = localControlGuidance ? `${baseRolePrompt}\n\n${localControlGuidance}` : baseRolePrompt;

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
        sessionStore.addMessage(id, { id: `m-${randomUUID().slice(0, 8)}`, role: 'user', content: q.content, deliveryMode: q.mode });
        wire.push({ role: 'user', content: q.content });
        sessionStore.checkpoint(id, runId, 'running', token, `注入 ${q.mode} 指令`);
      }
      this.pushSession(id);
    };

    const heartbeat = setInterval(() => {
      sessionStore.renewLock(id, this.owner, token);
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
          sessionStore.renewLock(id, this.owner, token);

          const msgId = `m-a-${randomUUID().slice(0, 8)}`;
          sessionStore.addMessage(id, { id: msgId, role: 'assistant', content: '', status: 'streaming' });
          active.liveText.set(msgId, '');
          this.pushSession(id);

          let text = '';
          const llm = await streamLLM({
            messages: wire,
            tools: roleTools,
            sessionId: id,
            signal: active.abort.signal,
            onDelta: (chunk) => {
              text += chunk;
              active.liveText.set(msgId, text);
              this.emit(id, { type: 'delta', sessionId: id, messageId: msgId, text: chunk });
            },
          });

          if (llm.toolCalls.length === 0) {
            completedNaturally = true;
            lastAssistantText = text;
            active.liveText.delete(msgId);
            sessionStore.updateMessage(msgId, text, 'done');
            wire.push({ role: 'assistant', content: text });
            sessionStore.checkpoint(id, runId, 'running', token, `Turn ${turn} 落盘`);
            this.pushSession(id);

            const steers = this.takeQueue(id, 'steer');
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
              const argsHash = hashToolArgs(tc.name, tc.args);
              const summary = formatApprovalSummary(tc.name, tc.args);
              const rec: ToolCallRecord = {
                id: tc.id,
                name: tc.name,
                riskTier,
                args: tc.args,
                status: 'awaiting_approval',
              };
              records.push(rec);
              active.liveText.delete(msgId);
              sessionStore.updateMessage(msgId, text, 'done', records);

              const approval = sessionStore.createApproval({
                sessionId: id,
                agentId: agent?.id ?? 'dabai',
                messageId: msgId,
                toolCallId: tc.id,
                toolName: tc.name,
                riskTier,
                args: tc.args,
                argsHash,
                summary,
                expiresAt: new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS).toISOString(),
              });

              sessionStore.checkpoint(id, runId, 'awaiting_approval', token, `挂起等待 L3 审批：${tc.name}`, {
                kind: 'approval_suspended',
                approvalId: approval.id,
                toolCallId: tc.id,
                toolName: tc.name,
                riskTier,
                argsHash,
              });
              sessionStore.releaseLock(id, token, 'awaiting_approval');
              this.runs.delete(id);
              this.pushSession(id);
              this.emitGlobal({
                type: 'approval_requested',
                approvalId: approval.id,
                agentId: agent?.id ?? 'dabai',
                agentName: agent?.name ?? '大白',
                avatar: agent?.avatar ?? 'dabai',
                sessionId: id,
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
                  sessionId: id,
                  createdAt: approval.createdAt,
                });
              }
              this.emitGlobal({ type: 'agents_changed' });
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
            this.pushSession(id);

            const t0 = Date.now();
            try {
              if (!def) {
                rec.result = `未知工具：${tc.name}`;
                rec.status = 'error';
              } else if (!permitted) {
                rec.result = `当前角色无权调用工具：${tc.name}`;
                rec.status = 'error';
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
              rec.status = 'error';
              rec.result = e instanceof Error ? e.message : '工具执行失败';
            }
            rec.durationMs = Date.now() - t0;

            sessionStore.updateMessage(msgId, text, 'streaming', records);
            wire.push({ role: 'tool', tool_call_id: tc.id, content: rec.result });

            sessionStore.checkpoint(id, runId, 'running', token, `完成工具 ${tc.name} (${rec.status})`, {
              kind: 'tool_result',
              toolCallId: tc.id,
              toolName: tc.name,
              status: rec.status,
              durationMs: rec.durationMs,
            });
            this.pushSession(id);

            const steers = this.takeQueue(id, 'steer');
            if (steers.length > 0) {
              interruptedBySteer = true;
              active.liveText.delete(msgId);
              sessionStore.updateMessage(msgId, text, 'done', records);
              injectQueued(steers);
              break;
            }
          }

          if (!interruptedBySteer && turnImages.length > 0) {
            compactOlderVisionMessages(wire);
            wire.push(buildVisionUserMessage(turnImages.slice(-MAX_TURN_VISION_IMAGES)));
          }

          active.liveText.delete(msgId);
          sessionStore.updateMessage(msgId, text, 'done', records);
          this.pushSession(id);
        }

        const nextFollowUp = this.takeQueue(id, 'follow_up', true);
        if (nextFollowUp.length > 0 && turn < MAX_TURNS) {
          injectQueued(nextFollowUp);
          continue outer;
        }
        break;
      }

      // 若达到单次最大工具轮次仍未输出总结，强制追加一轮纯文本收尾汇报，避免静默中断
      if (!completedNaturally && !active.abort.signal.aborted) {
        sessionStore.renewLock(id, this.owner, token);
        wire.push({
          role: 'user',
          content: `[系统提示] 本轮已达到最大连续执行步数上限（${MAX_TURNS} 步）。请不再调用工具，直接用简洁中文向用户汇报目前已完成的进度和结果；如果任务尚未全部做完，说明还差哪一步，并提示用户回复「继续」即可接着执行。`,
        });
        const wrapMsgId = `m-a-${randomUUID().slice(0, 8)}`;
        sessionStore.addMessage(id, { id: wrapMsgId, role: 'assistant', content: '', status: 'streaming' });
        active.liveText.set(wrapMsgId, '');
        this.pushSession(id);

        let wrapText = '';
        await streamLLM({
          messages: wire,
          tools: [],
          sessionId: id,
          signal: active.abort.signal,
          onDelta: (chunk) => {
            wrapText += chunk;
            active.liveText.set(wrapMsgId, wrapText);
            this.emit(id, { type: 'delta', sessionId: id, messageId: wrapMsgId, text: chunk });
          },
        });
        lastAssistantText =
          wrapText.trim() || `本轮已执行满 ${MAX_TURNS} 步并暂停，回复「继续」我可以接着完成剩余操作。`;
        active.liveText.delete(wrapMsgId);
        sessionStore.updateMessage(wrapMsgId, lastAssistantText, 'done');
        sessionStore.checkpoint(id, runId, 'running', token, `达到步数上限 (${MAX_TURNS})，输出收尾汇报`);
        this.pushSession(id);
      }

      sessionStore.checkpoint(id, runId, 'completed', token, '运行完成并释放写锁');
      sessionStore.releaseLock(id, token, 'completed');
      this.runs.delete(id);
      this.pushSession(id);

      // 若是定时/主动触发的专项角色，累加未读数并向所有在线端推全局桌面提醒
      if (notifyOnFinish && agent && !agent.isDefault && lastAssistantText) {
        const hasActiveViewer = (this.listeners.get(id)?.size ?? 0) > 0;
        if (!hasActiveViewer) {
          sessionStore.incrementAgentUnread(agent.id);
        }
        const createdAt = new Date().toISOString();
        this.emitGlobal({
          type: 'agent_notification',
          agentId: agent.id,
          agentName: agent.name,
          avatar: agent.avatar,
          sessionId: id,
          preview: lastAssistantText.replace(/\s+/g, ' ').slice(0, 90),
          createdAt,
        });
        if (agent.notifyChannels?.length) {
          void dispatchNotifications(agent.notifyChannels, {
            title: `${agent.name} 发来提醒`,
            body: lastAssistantText.slice(0, 1200),
            eventType: 'scheduled_reminder',
            agentId: agent.id,
            agentName: agent.name,
            sessionId: id,
            createdAt,
          });
        }
      }
      this.emitGlobal({ type: 'agents_changed' });

      void this.postRunTasks(
        id,
        isFirstTurn,
        initialUserText,
        lastUserText,
        lastAssistantText,
        notifyOnFinish,
        agent?.id ?? 'dabai',
      );
    } catch (err) {
      const aborted = active.abort.signal.aborted;
      const errMsg = err instanceof Error ? err.message : '执行失败';

      for (const [msgId, partial] of active.liveText.entries()) {
        const final = aborted
          ? partial || '（已停止生成）'
          : `${partial}${partial ? '\n\n' : ''}[异常] ${errMsg}`;
        sessionStore.updateMessage(msgId, final, aborted ? 'aborted' : 'error');
      }
      if (aborted) this.queues.delete(id);

      const status = aborted ? 'idle' : 'error';
      sessionStore.checkpoint(id, runId, status, token, aborted ? '手动停止' : errMsg.slice(0, 80));
      sessionStore.releaseLock(id, token, status);
      this.runs.delete(id);
      if (!aborted) this.emit(id, { type: 'error', sessionId: id, message: errMsg });
      this.pushSession(id);
      this.emitGlobal({ type: 'agents_changed' });
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async postRunTasks(
    sessionId: string,
    isFirstTurn: boolean,
    initialUserText: string,
    lastUserText: string,
    lastAssistantText: string,
    isScheduled: boolean,
    agentId: string,
  ): Promise<void> {
    if (isFirstTurn) {
      const smartTitle = await generateSmartTitle(initialUserText);
      if (smartTitle) {
        sessionStore.setTitle(sessionId, smartTitle);
        this.pushSession(sessionId);
      }
    }
    if (!isScheduled && lastAssistantText) {
      await reflectAfterTurn(lastUserText, lastAssistantText, agentId);
    }
    const compacted = await compactSessionIfNeeded(sessionId).catch(() => ({ compacted: false }));
    if (compacted.compacted) {
      this.pushSession(sessionId);
    }
  }
}

export const sessionRuntime = new SessionRuntime();
