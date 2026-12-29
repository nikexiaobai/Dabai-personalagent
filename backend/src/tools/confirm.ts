import { randomUUID } from 'node:crypto';

type Decision = 'approved' | 'rejected' | 'timeout';

// 每个应用独立管理确认请求。注册后再通过 SSE 发送 id，避免漏掉立即返回的决定。
export class Confirmations {
  private pending = new Map<string, (approved: boolean) => boolean>();

  request(timeoutMs: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = randomUUID();
    const expires = Date.now() + timeoutMs;
    const decision = new Promise<Decision>((resolve) => {
      const finish = (value: Decision) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(id);
        resolve(value);
      };
      const cancel = () => finish('rejected');
      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.set(id, (approved) => {
        if (Date.now() >= expires) {
          finish('timeout');
          return false;
        }
        finish(approved ? 'approved' : 'rejected');
        return true;
      });
    });
    return { id, decision };
  }

  respond(id: string, approved: boolean): boolean {
    return this.pending.get(id)?.(approved) ?? false;
  }
}
