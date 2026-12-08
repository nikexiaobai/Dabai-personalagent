import { getSandboxProvider } from '../tools/providers/sandbox.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { SANDBOX_IDLE_PAUSE_MS } from './types.ts';

export class SandboxReaper {
  private readonly pausedSandboxes = new Set<string>();

  markActive(sandboxId?: string | null): void {
    if (sandboxId) this.pausedSandboxes.delete(sandboxId);
  }

  destroyForSession(sessionId: string): void {
    const sandboxId = sessionStore.getSandboxId(sessionId);
    if (!sandboxId) return;
    this.pausedSandboxes.delete(sandboxId);
    try {
      const provider = getSandboxProvider();
      if (provider) void provider.destroy(sandboxId).catch(() => {});
    } catch {
      // ignore missing provider configuration during cleanup
    }
  }

  /**
   * 定时巡检空闲沙箱：会话无活跃执行且超过阈值后调用 provider.pause 释放资源
   */
  async reapIdle(isSessionRunning: (sessionId: string) => boolean, idleMs = SANDBOX_IDLE_PAUSE_MS): Promise<number> {
    let provider: ReturnType<typeof getSandboxProvider>;
    try {
      provider = getSandboxProvider();
    } catch {
      return 0;
    }
    if (!provider) return 0;

    const now = Date.now();
    let pausedCount = 0;
    for (const item of sessionStore.listBoundSandboxes()) {
      if (isSessionRunning(item.id) || item.status === 'running') continue;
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

  async pauseAllActive(): Promise<void> {
    let provider: ReturnType<typeof getSandboxProvider>;
    try {
      provider = getSandboxProvider();
    } catch {
      return;
    }
    if (!provider) return;
    const activeSandboxes = sessionStore
      .listBoundSandboxes()
      .filter((s) => !this.pausedSandboxes.has(s.sandboxId));
    await Promise.allSettled(activeSandboxes.map((s) => provider.pause(s.sandboxId)));
  }
}
