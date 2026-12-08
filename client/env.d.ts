/**
 * Minimal platform-agnostic Fetch & Timer declarations for @dabai/client.
 * Keeps client/ strictly free of DOM (window/document/EventSource) and Node globals per SPEC §3.4.
 */
interface GlobalFetchHeadersInit {
  [key: string]: string;
}

interface RequestInit {
  method?: string;
  headers?: GlobalFetchHeadersInit;
  body?: string;
  signal?: AbortSignal;
}

interface ReadableBodyStub {
  cancel?: () => Promise<void>;
}

interface Response {
  readonly ok: boolean;
  readonly status: number;
  readonly body?: ReadableBodyStub | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

interface AbortSignal {
  readonly aborted: boolean;
  addEventListener?(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: 'abort', listener: () => void): void;
}

declare class AbortController {
  readonly signal: AbortSignal;
  abort(): void;
}

declare function fetch(input: string, init?: RequestInit): Promise<Response>;
declare function setTimeout(handler: () => void, timeout?: number): unknown;
declare function clearTimeout(handle: unknown): void;
