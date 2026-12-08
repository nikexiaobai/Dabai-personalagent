import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { buildIsolatedChildEnv, resolveVaultTemplate } from '../../vault/secrets.ts';
import type { McpRemoteTool, McpServerConfig, McpToolCallResult, McpTransportClient } from './types.ts';

const PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const MIN_INIT_TIMEOUT_MS = 45_000;
const MAX_STDERR_RING_CHARS = 1600;

function resolveTimeoutMs(cfg: McpServerConfig, isInit = false): number {
  const base =
    typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs) && cfg.timeoutMs >= 1_000
      ? Math.min(Math.floor(cfg.timeoutMs), 180_000)
      : DEFAULT_RPC_TIMEOUT_MS;
  return isInit ? Math.max(base, MIN_INIT_TIMEOUT_MS) : base;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export type McpFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * 标准 MCP stdio 传输客户端（行分隔 JSON-RPC 2.0 + 隔离最小环境变量 + stderr 排空防死锁）
 */
export function createStdioMcpClient(cfg: McpServerConfig): McpTransportClient {
  if (!cfg.command?.trim()) {
    throw new Error(`MCP 服务 ${cfg.id} 缺少 command 配置`);
  }

  let child: ChildProcessWithoutNullStreams | null = null;
  let initPromise: Promise<void> | null = null;
  let nextId = 1;
  let buffer = '';
  let stderrTail = '';
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  const rejectAll = (reason: Error) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(reason);
    }
  };

  const ensureSpawned = (): ChildProcessWithoutNullStreams => {
    if (child && !child.killed) return child;
    buffer = '';
    stderrTail = '';
    const proc = spawn(cfg.command!, cfg.args ?? [], {
      cwd: cfg.cwd || undefined,
      env: buildIsolatedChildEnv(cfg.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // 必须持续消费 stderr，防止外部 MCP 子进程输出超过 64KB 管道缓冲导致写阻塞死锁
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-MAX_STDERR_RING_CHARS);
    });

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line) as JsonRpcResponse;
        } catch {
          continue;
        }
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const entry = pending.get(msg.id)!;
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || `MCP RPC 错误 (${msg.error.code ?? -1})`));
          } else {
            entry.resolve(msg.result);
          }
        }
      }
    });

    proc.stdin.on('error', () => {});
    proc.on('error', (err) => {
      child = null;
      initPromise = null;
      rejectAll(new Error(`MCP 子进程启动失败 (${cfg.id}): ${err.message}`));
    });
    proc.on('exit', (code, signal) => {
      if (child === proc) {
        child = null;
        initPromise = null;
      }
      buffer = '';
      const errDetail = stderrTail.replace(/\s+/g, ' ').trim().slice(-240);
      rejectAll(
        new Error(
          `MCP 子进程已退出 (${cfg.id}, code=${code ?? 'null'}, signal=${signal ?? 'none'})${errDetail ? `: ${errDetail}` : ''}`,
        ),
      );
    });

    child = proc;
    return proc;
  };

  const request = (method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> => {
    const proc = ensureSpawned();
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const limitMs = timeoutMs ?? resolveTimeoutMs(cfg, method === 'initialize');

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP 请求超时 (${cfg.id}:${method}, >${limitMs}ms)`));
      }, limitMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${payload}\n`, 'utf8', (err) => {
        if (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err);
        }
      });
    });
  };

  const notify = (method: string, params?: Record<string, unknown>) => {
    const proc = ensureSpawned();
    const payload = JSON.stringify(params ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method });
    proc.stdin.write(`${payload}\n`, 'utf8');
  };

  const ensureInitialized = (): Promise<void> => {
    if (child && !child.killed && initPromise) return initPromise;
    initPromise = (async () => {
      await request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'dabai-brain', version: '0.4.0' },
      });
      notify('notifications/initialized');
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
    return initPromise;
  };

  return {
    async initialize(): Promise<void> {
      await ensureInitialized();
    },

    async listTools(): Promise<McpRemoteTool[]> {
      await ensureInitialized();
      const res = (await request('tools/list', {})) as { tools?: McpRemoteTool[] } | undefined;
      return Array.isArray(res?.tools) ? res.tools : [];
    },

    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
      await ensureInitialized();
      const res = (await request('tools/call', { name, arguments: args })) as McpToolCallResult | undefined;
      return res ?? { content: [] };
    },

    async close(): Promise<void> {
      initPromise = null;
      rejectAll(new Error(`MCP 客户端已关闭 (${cfg.id})`));
      if (!child) return;
      const proc = child;
      child = null;
      try {
        proc.stdin.end();
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 800);
        killTimer.unref?.();
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    },
  };
}

function parseRpcFromSse(sseText: string, expectedId?: number): JsonRpcResponse {
  const lines = sseText.split('\n');
  let fallback: JsonRpcResponse | null = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const parsed = JSON.parse(data) as JsonRpcResponse;
      if (expectedId !== undefined && parsed.id === expectedId) {
        return parsed;
      }
      if (!fallback && (parsed.result !== undefined || parsed.error !== undefined)) {
        fallback = parsed;
      }
    } catch {
      // try earlier frame
    }
  }
  if (fallback) return fallback;
  throw new Error('HTTP MCP SSE 响应未包含有效 JSON-RPC 数据');
}

/**
 * 标准 MCP Streamable HTTP 传输客户端（支持 JSON 与 text/event-stream 响应）
 */
export function createHttpMcpClient(
  cfg: McpServerConfig,
  fetcher: McpFetcher = fetch,
): McpTransportClient {
  if (!cfg.url?.trim()) {
    throw new Error(`HTTP MCP 服务 ${cfg.id} 缺少 url 配置`);
  }
  const endpoint = resolveVaultTemplate(cfg.url.trim());
  let nextId = 1;
  let sessionId: string | null = null;

  const buildHeaders = (): Record<string, string> => {
    const out: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (cfg.headers) {
      for (const [k, v] of Object.entries(cfg.headers)) {
        if (typeof v === 'string') out[k] = resolveVaultTemplate(v);
      }
    }
    if (sessionId) out['Mcp-Session-Id'] = sessionId;
    return out;
  };

  const rpc = async (method: string, params?: Record<string, unknown>, isNotification = false): Promise<unknown> => {
    const reqId = isNotification ? undefined : nextId++;
    const bodyObj = isNotification
      ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
      : { jsonrpc: '2.0', id: reqId, method, params: params ?? {} };

    let res: Response;
    try {
      res = await fetcher(endpoint, {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(resolveTimeoutMs(cfg, method === 'initialize')),
      });
    } catch (err) {
      const cause = err && typeof err === 'object' && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
      const causeMsg =
        cause && typeof cause === 'object'
          ? (cause as { code?: string; message?: string }).code || (cause as { message?: string }).message
          : typeof cause === 'string'
            ? cause
            : '';
      const baseMsg = err instanceof Error ? err.message : String(err);
      throw new Error(causeMsg ? `${baseMsg} (${causeMsg})` : baseMsg);
    }

    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;

    if (isNotification) return undefined;
    const raw = await res.text();
    if (!res.ok) {
      const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 180);
      throw new Error(
        `HTTP MCP 请求失败 (${cfg.id}:${method}, HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
      );
    }
    if (!raw.trim()) {
      return {};
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    let msg: JsonRpcResponse;
    if (ct.includes('text/event-stream')) {
      msg = parseRpcFromSse(raw, reqId);
    } else {
      try {
        msg = JSON.parse(raw) as JsonRpcResponse;
      } catch {
        throw new Error(`HTTP MCP 响应不是有效的 JSON (${cfg.id}:${method})`);
      }
    }
    if (msg.error) {
      throw new Error(msg.error.message || `MCP RPC 错误 (${msg.error.code ?? -1})`);
    }
    return msg.result;
  };

  return {
    async initialize(): Promise<void> {
      await rpc('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'dabai-brain', version: '0.4.0' },
      });
      await rpc('notifications/initialized', undefined, true).catch(() => {});
    },

    async listTools(): Promise<McpRemoteTool[]> {
      const res = (await rpc('tools/list', {})) as { tools?: McpRemoteTool[] } | undefined;
      return Array.isArray(res?.tools) ? res.tools : [];
    },

    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
      const res = (await rpc('tools/call', { name, arguments: args })) as McpToolCallResult | undefined;
      return res ?? { content: [] };
    },

    async close(): Promise<void> {
      sessionId = null;
    },
  };
}
