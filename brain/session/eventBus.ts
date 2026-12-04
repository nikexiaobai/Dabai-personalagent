import type { AgentEvent, GlobalEvent } from '@dabai/shared';

export class SessionEventBus {
  private readonly sessionListeners = new Map<string, Set<(e: AgentEvent) => void>>();
  private readonly globalListeners = new Set<(e: GlobalEvent) => void>();

  subscribeSession(sessionId: string, fn: (e: AgentEvent) => void): () => void {
    const set = this.sessionListeners.get(sessionId) ?? new Set();
    set.add(fn);
    this.sessionListeners.set(sessionId, set);

    return () => {
      set.delete(fn);
      if (set.size === 0) this.sessionListeners.delete(sessionId);
    };
  }

  subscribeGlobal(fn: (e: GlobalEvent) => void): () => void {
    this.globalListeners.add(fn);
    return () => {
      this.globalListeners.delete(fn);
    };
  }

  emitSession(sessionId: string, event: AgentEvent): void {
    for (const fn of this.sessionListeners.get(sessionId) ?? []) fn(event);
  }

  emitGlobal(event: GlobalEvent): void {
    for (const fn of this.globalListeners) fn(event);
  }

  hasSessionViewer(sessionId: string): boolean {
    return (this.sessionListeners.get(sessionId)?.size ?? 0) > 0;
  }

  clearSession(sessionId: string): void {
    this.sessionListeners.delete(sessionId);
  }
}
