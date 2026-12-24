import { randomUUID } from 'node:crypto';

interface PendingConfirm {
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ConfirmGate {
  private readonly pending = new Map<string, PendingConfirm>();

  request(timeoutMs: number): { id: string; decision: Promise<boolean> } {
    const id = `cfm_${randomUUID().replace(/-/g, '').slice(0, 10)}`;

    const decision = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(false);
      }, timeoutMs);

      this.pending.set(id, { resolve, timer });
    });

    return { id, decision };
  }

  resolve(id: string, approved: boolean): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.resolve(approved);
    return true;
  }

  cancel(id: string): void {
    this.resolve(id, false);
  }
}
