import { constants } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { ensureDataDirectory, hasDataFile } from '../config/data-path.js';
import path from 'node:path';

export interface TurnTraceBase {
  ts: string;
  traceId: string;
  sessionId: string;
}

export type TraceRecord =
  | (TurnTraceBase & {
      event: 'turn_start';
      userText: string;
    })
  | (TurnTraceBase & {
      event: 'llm_step';
      step: number;
      durationMs: number;
      model: string;
      toolCallCount: number;
      toolNames: string[];
      contentChars: number;
      contentPreview: string;
    })
  | (TurnTraceBase & {
      event: 'tool_call';
      step: number;
      callId: string;
      tool: string;
      args: Record<string, unknown>;
      ok: boolean;
      durationMs: number;
      outputChars: number;
      output: string;
    })
  | (TurnTraceBase & {
      event: 'turn_end';
      steps: number;
      durationMs: number;
      status: 'done' | 'max_steps' | 'error';
      error?: string;
    });

type TracePayload =
  | { event: 'turn_start'; userText: string }
  | {
      event: 'llm_step';
      step: number;
      durationMs: number;
      model: string;
      toolCallCount: number;
      toolNames: string[];
      contentChars: number;
      contentPreview: string;
    }
  | {
      event: 'tool_call';
      step: number;
      callId: string;
      tool: string;
      args: Record<string, unknown>;
      ok: boolean;
      durationMs: number;
      outputChars: number;
      output: string;
    }
  | {
      event: 'turn_end';
      steps: number;
      durationMs: number;
      status: 'done' | 'max_steps' | 'error';
      error?: string;
    };

const MAX_LOG_TEXT = 2_000;

export function truncateForTrace(text: string, limit = MAX_LOG_TEXT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}... [truncated ${text.length - limit} chars]`;
}

export function sanitizeArgsForTrace(
  args: Record<string, unknown>,
  limit = 1_000,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = typeof value === 'string' ? truncateForTrace(value, limit) : value;
  }
  return out;
}

export class TraceLogger {
  constructor(
    private readonly tracesDir: string,
    private readonly traceId: string,
    private readonly sessionId: string,
    private readonly apiKey: string,
  ) {}

  private filePath(isoTime: string): string {
    const day = isoTime.slice(0, 10);
    return path.join(this.tracesDir, `${day}.jsonl`);
  }

  async log(payload: TracePayload): Promise<void> {
    const ts = new Date().toISOString();
    const record: TraceRecord = {
      ts,
      traceId: this.traceId,
      sessionId: this.sessionId,
      ...payload,
    };

    try {
      const line = JSON.stringify(record, (_key, value) =>
        this.apiKey && typeof value === 'string' ? value.replaceAll(this.apiKey, '[REDACTED]') : value,
      );
      this.printSummary(JSON.parse(line));
      await ensureDataDirectory(path.dirname(this.tracesDir));
      await ensureDataDirectory(this.tracesDir);
      const file = this.filePath(ts);
      await hasDataFile(file);
      await appendFile(file, line + '\n', {
        mode: 0o600,
        flag: constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
      });
    } catch {
      // 追踪写入失败不能中断对话或泄露本地文件路径。
      console.warn(`[trace:${this.traceId}] failed to write trace log`);
    }
  }

  private printSummary(record: TraceRecord): void {
    const prefix = `[trace:${record.traceId}]`;
    switch (record.event) {
      case 'turn_start':
        console.log(
          `${prefix} start session=${record.sessionId} input=${JSON.stringify(truncateForTrace(record.userText, 120))}`,
        );
        break;
      case 'llm_step':
        console.log(
          `${prefix} step=${record.step} llm ${record.durationMs}ms model=${record.model} tools=${record.toolNames.join(',') || 'none'} chars=${record.contentChars}`,
        );
        break;
      case 'tool_call':
        console.log(
          `${prefix} step=${record.step} tool=${record.tool} ok=${record.ok} ${record.durationMs}ms args=${JSON.stringify(record.args)} outputChars=${record.outputChars}`,
        );
        break;
      case 'turn_end':
        console.log(
          `${prefix} end status=${record.status} steps=${record.steps} total=${record.durationMs}ms${record.error ? ` error=${JSON.stringify(record.error)}` : ''}`,
        );
        break;
    }
  }
}
