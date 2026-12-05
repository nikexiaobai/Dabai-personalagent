import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ScreenLeaseState } from '@dabai/shared';

const execFileAsync = promisify(execFile);

export class ScreenLeasePreemptedError extends Error {
  constructor(message = '检测到人类接管屏幕，已立即原子暂停电脑操控') {
    super(message);
    this.name = 'ScreenLeasePreemptedError';
  }
}

export function isScreenControlTool(toolName: string): boolean {
  return toolName.startsWith('mcp__mac_desktop__') || toolName.startsWith('mcp__local_browser__');
}

export type IdleTimeReader = () => Promise<number | null>;

/**
 * 读取 macOS IOHIDSystem 的 HIDIdleTime（距上次真实鼠键活动的毫秒数，无需额外授权）
 */
export async function readMacHidIdleMs(): Promise<number | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await execFileAsync('ioreg', ['-c', 'IOHIDSystem'], { timeout: 1500 });
    const match = stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    if (!match) return null;
    const ns = Number(match[1]);
    return Number.isFinite(ns) ? Math.floor(ns / 1_000_000) : null;
  } catch {
    return null;
  }
}

export interface ScreenLeaseOptions {
  readIdleMs?: IdleTimeReader;
  pollIntervalMs?: number;
  leaseTtlMs?: number;
  postActionGraceMs?: number;
  humanActiveThresholdMs?: number;
}

/**
 * 单资源屏幕租约管理器（Screen Lease）：
 * 1. 同一时刻仅允许一个会话持有屏幕/浏览器操控权，禁止后台多任务抢鼠标
 * 2. 监测人类鼠键活动（避开 Agent 自身点击窗口），人类接管瞬间原子暂停
 * 3. 统计单轮截图「用后即焚」销毁计数，随时可手动接管/归还续跑
 */
export class ScreenLeaseManager {
  private readonly readIdleMs: IdleTimeReader;
  private readonly pollIntervalMs: number;
  private readonly leaseTtlMs: number;
  private readonly postActionGraceMs: number;
  private readonly humanActiveThresholdMs: number;

  private holderSessionId: string | null = null;
  private holderAgentName: string | null = null;
  private pausedByHuman = false;
  private pauseReason: string | null = null;
  private acquiredAt: number | null = null;
  private expiresAt: number | null = null;
  private burnedScreenshots = 0;

  private agentActionDepth = 0;
  private lastAgentActionEndedAt = 0;
  private onPreemptCallback: ((reason: string) => void) | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private readonly changeListeners = new Set<(state: ScreenLeaseState) => void>();

  constructor(options: ScreenLeaseOptions = {}) {
    this.readIdleMs = options.readIdleMs ?? readMacHidIdleMs;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.leaseTtlMs = options.leaseTtlMs ?? 120_000;
    this.postActionGraceMs = options.postActionGraceMs ?? 550;
    this.humanActiveThresholdMs = options.humanActiveThresholdMs ?? 350;
  }

  getState(): ScreenLeaseState {
    const now = Date.now();
    const expired = this.expiresAt !== null && this.expiresAt <= now && !this.pausedByHuman;
    if (expired && this.holderSessionId) {
      this.clearHolder();
    }
    return {
      active: Boolean(this.holderSessionId && !this.pausedByHuman),
      holderSessionId: this.holderSessionId,
      holderAgentName: this.holderAgentName,
      pausedByHuman: this.pausedByHuman,
      pauseReason: this.pauseReason,
      acquiredAt: this.acquiredAt ? new Date(this.acquiredAt).toISOString() : null,
      expiresAt: this.expiresAt ? new Date(this.expiresAt).toISOString() : null,
      burnedScreenshots: this.burnedScreenshots,
    };
  }

  onChange(fn: (state: ScreenLeaseState) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  private notify(): void {
    const snap = this.getState();
    for (const fn of this.changeListeners) {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    }
  }

  acquire(sessionId: string, agentName: string, onPreempt: (reason: string) => void): void {
    const now = Date.now();
    if (this.expiresAt !== null && this.expiresAt <= now && !this.pausedByHuman) {
      this.clearHolder();
    }

    if (this.pausedByHuman) {
      throw new ScreenLeasePreemptedError(
        this.pauseReason || '屏幕租约正处于人类接管暂停状态，请先点击「归还屏幕」后再继续操控',
      );
    }

    if (this.holderSessionId && this.holderSessionId !== sessionId) {
      throw new Error(
        `屏幕租约正被「${this.holderAgentName || this.holderSessionId}」独占使用，为防止抢占鼠标与窗口焦点已拒绝并发操控`,
      );
    }

    const isFresh = this.holderSessionId !== sessionId;
    this.holderSessionId = sessionId;
    this.holderAgentName = agentName;
    this.acquiredAt = this.acquiredAt ?? now;
    this.expiresAt = now + this.leaseTtlMs;
    this.onPreemptCallback = onPreempt;
    if (isFresh) {
      this.lastAgentActionEndedAt = now;
    }

    this.startWatcher();
    if (isFresh) this.notify();
  }

  beginAgentAction(sessionId: string): void {
    if (this.holderSessionId !== sessionId) return;
    if (this.pausedByHuman) {
      throw new ScreenLeasePreemptedError(this.pauseReason || undefined);
    }
    this.agentActionDepth += 1;
    this.expiresAt = Date.now() + this.leaseTtlMs;
  }

  endAgentAction(sessionId: string): void {
    if (this.holderSessionId !== sessionId) return;
    this.agentActionDepth = Math.max(0, this.agentActionDepth - 1);
    this.lastAgentActionEndedAt = Date.now();
    this.expiresAt = Date.now() + this.leaseTtlMs;
  }

  isPreemptedFor(sessionId: string): boolean {
    return this.pausedByHuman && this.holderSessionId === sessionId;
  }

  preempt(reason = '你接管了鼠标/键盘，已立即原子暂停电脑操控'): ScreenLeaseState {
    if (!this.holderSessionId) {
      this.pausedByHuman = false;
      this.pauseReason = null;
      this.notify();
      return this.getState();
    }
    if (this.pausedByHuman) return this.getState();

    this.pausedByHuman = true;
    this.pauseReason = reason;
    this.stopWatcher();

    const cb = this.onPreemptCallback;
    this.onPreemptCallback = null;
    this.notify();
    cb?.(reason);
    return this.getState();
  }

  resume(expectedSessionId?: string): { resumedSessionId: string | null; state: ScreenLeaseState } {
    const targetSessionId = expectedSessionId || this.holderSessionId;
    if (!this.pausedByHuman) {
      return { resumedSessionId: null, state: this.getState() };
    }
    if (expectedSessionId && this.holderSessionId && this.holderSessionId !== expectedSessionId) {
      return { resumedSessionId: null, state: this.getState() };
    }

    this.clearHolder();
    this.notify();
    return { resumedSessionId: targetSessionId, state: this.getState() };
  }

  release(sessionId: string, options?: { preserveIfPaused?: boolean }): void {
    if (this.holderSessionId !== sessionId) return;
    if (this.pausedByHuman && options?.preserveIfPaused) {
      this.stopWatcher();
      this.onPreemptCallback = null;
      this.agentActionDepth = 0;
      return;
    }
    this.clearHolder();
    this.notify();
  }

  recordBurnedScreenshots(count: number): void {
    if (count <= 0) return;
    this.burnedScreenshots += count;
    this.notify();
  }

  /**
   * 单次检测（同时供定时器与单元测试直接驱动）
   */
  async pollOnce(): Promise<boolean> {
    if (this.polling || !this.holderSessionId || this.pausedByHuman) return false;
    if (this.agentActionDepth > 0) return false;

    const now = Date.now();
    if (now - this.lastAgentActionEndedAt < this.postActionGraceMs) return false;

    this.polling = true;
    try {
      const idleMs = await this.readIdleMs();
      if (
        idleMs !== null &&
        idleMs < this.humanActiveThresholdMs &&
        this.holderSessionId &&
        !this.pausedByHuman &&
        this.agentActionDepth === 0 &&
        Date.now() - this.lastAgentActionEndedAt >= this.postActionGraceMs
      ) {
        this.preempt('检测到你移动了鼠标或敲击键盘，已立即原子暂停电脑操控');
        return true;
      }
      return false;
    } finally {
      this.polling = false;
    }
  }

  private startWatcher(): void {
    if (this.pollTimer || this.pollIntervalMs <= 0) return;
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  private stopWatcher(): void {
    if (!this.pollTimer) return;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private clearHolder(): void {
    this.stopWatcher();
    this.holderSessionId = null;
    this.holderAgentName = null;
    this.pausedByHuman = false;
    this.pauseReason = null;
    this.acquiredAt = null;
    this.expiresAt = null;
    this.agentActionDepth = 0;
    this.onPreemptCallback = null;
  }
}

export const screenLease = new ScreenLeaseManager();
