import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

export function createSSEStreamResponse(
  c: Context,
  subscribe: (send: (event: string, data: unknown) => void) => () => void,
  pingIntervalMs: number,
) {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let cleanedUp = false;
    let resolveDone: (() => void) | null = null;
    let unsub: (() => void) | null = null;
    let timer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      closed = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      unsub?.();
      unsub = null;
      resolveDone?.();
    };

    let chain = Promise.resolve();
    const send = (event: string, data: unknown) => {
      if (closed) return;
      chain = chain
        .then(() => {
          if (closed) return;
          return stream.writeSSE({ event, data: JSON.stringify(data) });
        })
        .catch(() => {
          cleanup();
        });
    };

    unsub = subscribe(send);
    timer = setInterval(() => send('ping', {}), pingIntervalMs);
    timer.unref?.();

    await new Promise<void>((resolve) => {
      resolveDone = resolve;
      if (stream.aborted) {
        cleanup();
        return;
      }
      stream.onAbort(cleanup);
    });
  });
}
