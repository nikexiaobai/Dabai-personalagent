import { randomUUID } from 'node:crypto';
import type { AgentEvent, PromptMode, QueuedPrompt, SessionDetail, ToolCallRecord } from '@dabai/shared';
import { generateSmartTitle, reflectAfterTurn } from '../memory/reflect.ts';
import { buildMemoryPrompt, ensureMemoryStore } from '../memory/store.ts';
import { getSandboxProvider, toolMap, tools } from '../skills/registry.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { streamLLM, type WireMessage } from './llm.ts';

const BASE_SYSTEM_PROMPT = [
  '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。',
  '需要查看时间、项目文件、记忆详情或运行代码计算时优先调用可用工具，不要瞎猜。',
  '在沙箱中运行脚本或代码验证请调用 `sandbox_exec`（零密钥隔离环境）。',
].join('\n');

const MAX_TURNS = 10;

interface ActiveRun {
  abort: AbortController;
  liveText: Map<string, string>;
}

/**
 * Pi Durable 运行时：
 * - Agent Loop（内循环 Tool + Effect Sandwich + Steer / 外循环 Follow-up）
 * - OpenViking L0/L1 渐进记忆装配 + 后台异步反思 & Alma 小模型起标题
 * - SQLite 持久化 + requestId 幂等 + 单写者锁 + 会话绑定沙箱清理
 */
class SessionRuntime {
  private readonly owner = `brain-${process.pid}`;
  private readonly listeners = new Map<string, Set<(e: AgentEvent) => void>>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, QueuedPrompt[]>();

  constructor() {
    ensureMemoryStore();
    const recovered = sessionStore.recoverOnStartup();
    if (recovered > 0) console.log(`[dabai-brain] 启动恢复了 ${recovered} 个中断会话`);
    sessionStore.ensureDefault();
  }

  list = () => sessionStore.list();
  create = (title?: string) => sessionStore.create(title?.trim() || '新对话');

  remove(id: string): boolean {
    this.abort(id);
    const sandboxId = sessionStore.getSandboxId(id);
    if (sandboxId) {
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

  abort(id: string): boolean {
    const run = this.runs.get(id);
    if (!run) return false;
    run.abort.abort();
    return true;
  }

  prompt(id: string, rawContent: string, mode?: PromptMode, requestId?: string) {
    const content = rawContent.trim();
    if (!content) throw new Error('消息不能为空');

    // Pi Durable 幂等提交：相同 requestId 直接返回原响应，防断网/双击重复执行
    if (requestId) {
      const cached = sessionStore.getIdempotent<{ accepted: boolean; delivery: string; deduplicated?: boolean }>(requestId);
      if (cached) return { ...cached, deduplicated: true };
    }

    // 运行中 → 进入 Pi 双队列（Steer 纠偏 / Follow-up 排队）
    if (this.runs.has(id)) {
      const delivery: PromptMode = mode ?? 'steer';
      const item: QueuedPrompt = { id: `q-${randomUUID().slice(0, 8)}`, mode: delivery, content };
      this.queues.set(id, [...(this.queues.get(id) ?? []), item]);
      this.pushSession(id);
      const res = { accepted: true, delivery };
      if (requestId) sessionStore.saveIdempotent(requestId, id, res);
      return res;
    }

    const token = sessionStore.acquireLock(id, this.owner);
    if (token === null) throw new Error('当前会话正被其他进程占用，请稍后重试');

    const detail = sessionStore.getDetail(id);
    const isFirstTurn = Boolean(detail && detail.messages.length === 0);
    if (isFirstTurn && detail?.title === '新对话') {
      sessionStore.setTitle(id, content.slice(0, 18));
    }

    sessionStore.addMessage(id, { id: `m-${randomUUID().slice(0, 8)}`, role: 'user', content, deliveryMode: 'prompt' });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(id, runId, 'running', token, '启动 Pi Agent Loop', { requestId });

    const active: ActiveRun = { abort: new AbortController(), liveText: new Map() };
    this.runs.set(id, active);
    this.pushSession(id);

    const res = { accepted: true, delivery: 'prompt' as const };
    if (requestId) sessionStore.saveIdempotent(requestId, id, res);

    void this.runLoop(id, runId, token, active, content, isFirstTurn);
    return res;
  }

  private emit(id: string, event: AgentEvent) {
    for (const fn of this.listeners.get(id) ?? []) fn(event);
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
  ) {
    const detail = sessionStore.getDetail(id);
    const systemPrompt = `${BASE_SYSTEM_PROMPT}\n\n${buildMemoryPrompt()}`;
    const wire: WireMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(detail?.messages ?? []).filter((m) => m.content).map((m) => ({ role: m.role, content: m.content })),
    ];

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

    try {
      let turn = 0;
      outer: while (true) {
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
            tools,
            sessionId: id,
            signal: active.abort.signal,
            onDelta: (chunk) => {
              text += chunk;
              active.liveText.set(msgId, text);
              this.emit(id, { type: 'delta', sessionId: id, messageId: msgId, text: chunk });
            },
          });

          if (llm.toolCalls.length === 0) {
            lastAssistantText = text;
            active.liveText.delete(msgId);
            sessionStore.updateMessage(msgId, text, 'done');
            wire.push({ role: 'assistant', content: text });
            sessionStore.checkpoint(id, runId, 'running', token, `Turn ${turn} 落盘`);
            this.pushSession(id);

            const steers = this.takeQueue(id, 'steer');
            if (steers.length > 0) {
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
          for (const tc of llm.toolCalls) {
            if (active.abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const def = toolMap.get(tc.name);
            const riskTier = def?.riskTier ?? 'L0';
            const rec: ToolCallRecord = { id: tc.id, name: tc.name, riskTier, args: tc.args, status: 'running' };
            records.push(rec);
            sessionStore.updateMessage(msgId, text, 'streaming', records);

            // Pi Durable Effect Sandwich（上层）：执行前先落盘 tool_intent 检查点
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
              rec.result = def ? await def.execute(tc.args, { sessionId: id }) : `未知工具：${tc.name}`;
              rec.status = def ? 'success' : 'error';
            } catch (e) {
              rec.status = 'error';
              rec.result = e instanceof Error ? e.message : '工具执行失败';
            }
            rec.durationMs = Date.now() - t0;

            sessionStore.updateMessage(msgId, text, 'streaming', records);
            wire.push({ role: 'tool', tool_call_id: tc.id, content: rec.result });

            // Pi Durable Effect Sandwich（下层）：执行后落盘 tool_result 检查点闭合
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
              active.liveText.delete(msgId);
              sessionStore.updateMessage(msgId, text, 'done', records);
              injectQueued(steers);
              break;
            }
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

      sessionStore.checkpoint(id, runId, 'completed', token, '运行完成并释放写锁');
      sessionStore.releaseLock(id, token, 'completed');
      this.runs.delete(id);
      this.pushSession(id);

      // 后台非阻塞任务（Alma 快小模型起标题 + MemOS/混元异步记忆反思）
      void this.postRunTasks(id, isFirstTurn, initialUserText, lastUserText, lastAssistantText);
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
    }
  }

  private async postRunTasks(
    sessionId: string,
    isFirstTurn: boolean,
    initialUserText: string,
    lastUserText: string,
    lastAssistantText: string,
  ): Promise<void> {
    if (isFirstTurn) {
      const smartTitle = await generateSmartTitle(initialUserText);
      if (smartTitle) {
        sessionStore.setTitle(sessionId, smartTitle);
        this.pushSession(sessionId);
      }
    }
    if (lastAssistantText) {
      await reflectAfterTurn(lastUserText, lastAssistantText);
    }
  }
}

export const sessionRuntime = new SessionRuntime();
