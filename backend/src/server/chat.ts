import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Response } from 'express';
import { AgentError, runTurn } from '../agent/loop.js';
import type { AppConfig } from '../config/env.js';
import { ModelError } from '../llm/client.js';
import type { Confirmations } from '../tools/confirm.js';
import type { ChatMessage, SseEvent } from '../types/index.js';

export async function streamChat(
  res: Response,
  config: AppConfig,
  confirmations: Confirmations,
  sessionId: string,
  message: string,
  history: ChatMessage[],
) {
  if (res.destroyed) return;
  const traceId = `tr_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const controller = new AbortController();
  const { signal } = controller;
  // 用户停止生成或切换会话时，取消模型、工具和正在等待的确认。
  res.once('close', () => controller.abort());
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  async function emit({ type, data }: SseEvent) {
    signal.throwIfAborted();
    const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    if (!res.write(frame)) await once(res, 'drain', { signal });
  }

  try {
    await runTurn({ config, traceId, sessionId, message, history, confirmations, signal, emit });
  } catch (error) {
    if (!signal.aborted && !res.destroyed) {
      const message = error instanceof ModelError || error instanceof AgentError
        ? error.message
        : '本轮对话未完成，请检查本地数据和服务配置。';
      await emit({ type: 'error', data: { message, traceId } });
    }
  } finally {
    controller.abort();
    if (!res.destroyed) res.end();
  }
}
