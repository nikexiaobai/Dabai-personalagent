import { randomUUID } from 'node:crypto';
import type { MessageAttachment, PromptMode, QueuedPrompt } from '@dabai/shared';

export class PromptQueueStore {
  private readonly queues = new Map<string, QueuedPrompt[]>();

  list(sessionId: string): QueuedPrompt[] {
    return [...(this.queues.get(sessionId) ?? [])];
  }

  enqueue(
    sessionId: string,
    mode: PromptMode,
    content: string,
    attachments?: MessageAttachment[],
  ): QueuedPrompt {
    const item: QueuedPrompt = {
      id: `q-${randomUUID().slice(0, 8)}`,
      mode,
      content,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    };
    this.queues.set(sessionId, [...(this.queues.get(sessionId) ?? []), item]);
    return item;
  }

  take(sessionId: string, mode: PromptMode, onlyFirst = false): QueuedPrompt[] {
    const q = this.queues.get(sessionId) ?? [];
    const picked: QueuedPrompt[] = [];
    const rest: QueuedPrompt[] = [];
    for (const item of q) {
      if (item.mode === mode && (!onlyFirst || picked.length === 0)) picked.push(item);
      else rest.push(item);
    }
    if (picked.length > 0) {
      if (rest.length) this.queues.set(sessionId, rest);
      else this.queues.delete(sessionId);
    }
    return picked;
  }

  clear(sessionId: string): void {
    this.queues.delete(sessionId);
  }

  clearAll(): void {
    this.queues.clear();
  }
}
