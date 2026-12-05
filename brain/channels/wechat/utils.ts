export const QR_TTL_MS = 5 * 60_000;
export const MAX_QR_REFRESH = 3;
export const STALE_PAUSE_MS = 60_000;
export const MAX_CONSECUTIVE_POLL_ERRORS = 4;
export const TURN_WAIT_TIMEOUT_MS = 180_000;
export const MAX_SEEN_IDS = 200;

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
