import { randomUUID } from 'node:crypto';
import type { AgentEvent, PromptMode, QueuedPrompt, SessionDetail, ToolCallRecord } from '@dabai/shared';
import { toolMap, tools } from '../skills/registry.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { streamLLM, type WireMessage } from './llm.ts';

const SYSTEM_PROMPT =
  '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。需要查看当前时间、项目目录或文件内容时优先调用工具，不要瞎猜。';
const MAX_TURNS = 10;

interface ActiveRun {
  abort: AbortController;
  liveText: Map<string, string>;
}

/**
 * Pi 核心运行时：Agent Loop（内循环工具+Steer / 外循环 Follow-up）+ SQLite 持久化 + 后台解耦广播
 */
class SessionRuntime {
  private readonly owner = `brain-${process.pid}`;
  private readonly listeners = new Map<string, Set<(e: AgentEvent) => void>>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, QueuedPrompt[]>();

  constructor() {
    const recovered = sessionStore.recoverOnStartup();
    if (recovered > 0) console.log(`[dabai-brain] 启动恢复了 ${recovered} 个中断会话`);
    sessionStore.ensureDefault();
  }

  list = () => sessionStore.list();
  create = (title?: string) => sessionStore.create(title?.trim() || '新对话');

  remove(id: string): boolean {
    this.abort(id);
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

  prompt(id: string, rawContent: string, mode?: PromptMode) {
    const content = rawContent.trim();
    if (!content) throw new Error('消息不能为空');

    // 运行中 → 进入 Pi 双队列（Steer 纠偏 / Follow-up 排队）
    if (this.runs.has(id)) {
      const delivery: PromptMode = mode ?? 'steer';
      const item: QueuedPrompt = { id: `q-${randomUUID().slice(0, 8)}`, mode: delivery, content };
      this.queues.set(id, [...(this.queues.get(id) ?? []), item]);
      this.pushSession(id);
      return { accepted: true, delivery };
    }

    const token = sessionStore.acquireLock(id, this.owner);
    if (token === null) throw new Error('当前会话正被其他进程占用，请稍后重试');

    const detail = sessionStore.getDetail(id);
    if (detail && detail.messages.length === 0 && detail.title === '新对话') {
      sessionStore.setTitle(id, content.slice(0, 18));
    }

    sessionStore.addMessage(id, { id: `m-${randomUUID().slice(0, 8)}`, role: 'user', content, deliveryMode: 'prompt' });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    sessionStore.checkpoint(id, runId, 'running', token, '启动 Pi Agent Loop');

    const active: ActiveRun = { abort: new AbortController(), liveText: new Map() };
    this.runs.set(id, active);
    this.pushSession(id);

    void this.runLoop(id, runId, token, active);
    return { accepted: true, delivery: 'prompt' as const };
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

  private async runLoop(id: string, runId: string, token: number, active: ActiveRun) {
    const detail = sessionStore.getDetail(id);
    const wire: WireMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...(detail?.messages ?? []).filter((m) => m.content).map((m) => ({ role: m.role, content: m.content })),
    ];

    const injectQueued = (items: QueuedPrompt[]) => {
      for (const q of items) {
        sessionStore.addMessage(id, { id: `m-${randomUUID().slice(0, 8)}`, role: 'user', content: q.content, deliveryMode: q.mode });
        wire.push({ role: 'user', content: q.content });
        sessionStore.checkpoint(id, runId, 'running', token, `注入 ${q.mode} 指令`);
      }
      this.pushSession(id);
    };

    try {
      let turn = 0;
      // 外循环：本轮收敛后继续消费 follow_up 队列
      outer: while (true) {
        // 内循环：LLM -> Tool -> Steer 立刻纠偏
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
            const rec: ToolCallRecord = { id: tc.id, name: tc.name, args: tc.args, status: 'running' };
            records.push(rec);
            sessionStore.updateMessage(msgId, text, 'streaming', records);
            this.pushSession(id);

            const t0 = Date.now();
            const def = toolMap.get(tc.name);
            try {
              rec.result = def ? await def.execute(tc.args) : `未知工具：${tc.name}`;
              rec.status = def ? 'success' : 'error';
            } catch (e) {
              rec.status = 'error';
              rec.result = e instanceof Error ? e.message : '工具执行失败';
            }
            rec.durationMs = Date.now() - t0;

            sessionStore.updateMessage(msgId, text, 'streaming', records);
            wire.push({ role: 'tool', tool_call_id: tc.id, content: rec.result });
            sessionStore.checkpoint(id, runId, 'running', token, `工具 ${tc.name} (${rec.status})`);
            this.pushSession(id);

            // Pi 核心：每次工具后立刻检查 Steer 纠偏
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
}

export const sessionRuntime = new SessionRuntime();
