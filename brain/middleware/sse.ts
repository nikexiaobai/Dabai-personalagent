import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

export function createSSEStreamResponse(
  c: Context,
  subscribe: (send: (event: string, data: unknown) => void) => () => void,
  pingIntervalMs: number,
) {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let chain = Promise.resolve();
    const send = (event: string, data: unknown) => {
      if (closed) return;
      chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {
        closed = true;
      });
    };

    const unsub = subscribe(send);
    const timer = setInterval(() => send('ping', {}), pingIntervalMs);

    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        closed = true;
        clearInterval(timer);
        unsub();
        resolve();
      });
    });
  });
}
