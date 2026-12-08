import type { WechatConnectionState } from '@dabai/shared';
import { saveWechatState, type PersistedWechatState } from '../../vault/wechatStore.ts';
import { isWechatUrgentControlCommand } from './inboundHandler.ts';
import {
  STALE_TOKEN_ERRCODE,
  extractInboundWechatMessage,
  getWechatUpdates,
  notifyWechatStart,
  type ParsedWechatInbound,
  type WechatFetcher,
} from './protocol.ts';
import { MAX_CONSECUTIVE_POLL_ERRORS, MAX_SEEN_IDS, STALE_PAUSE_MS, sleep } from './utils.ts';

export interface WechatMonitorCallbacks {
  getPersisted: () => PersistedWechatState | null;
  getState: () => WechatConnectionState;
  getLastError: () => string | null;
  setStatus: (patch: { state?: WechatConnectionState; message?: string; lastError?: string | null }) => void;
  onInbound: (inbound: ParsedWechatInbound) => Promise<void>;
}

/**
 * 微信长轮询监控器：
 * 维护拉取循环、消息去重窗口、退避重连与串行消费队列
 */
export class WechatMonitor {
  private abort: AbortController | null = null;
  private running = false;
  private readonly seenMsgIds: string[] = [];
  private readonly seenMsgSet = new Set<string>();
  private processingQueue: Promise<void> = Promise.resolve();

  private readonly fetcher: WechatFetcher;
  private readonly cb: WechatMonitorCallbacks;

  constructor(fetcher: WechatFetcher, cb: WechatMonitorCallbacks) {
    this.fetcher = fetcher;
    this.cb = cb;
  }

  isRunning(): boolean {
    return this.running;
  }

  stop(): void {
    if (this.abort) {
      this.abort.abort();
      this.abort = null;
    }
    this.running = false;
  }

  start(): void {
    const current = this.cb.getPersisted();
    if (!current) {
      throw new Error('尚未扫码绑定个人微信，请先扫码登录');
    }
    this.stop();
    const abort = new AbortController();
    this.abort = abort;
    this.running = true;
    this.cb.setStatus({
      state: 'connected',
      lastError: null,
      message: '个人微信已在线，可直接发文字/语音/图片遥控大白，也可接收提醒与 L3 审批。',
    });

    void notifyWechatStart(current.baseUrl, current.botToken, this.fetcher);
    void this.runLoop(abort);
  }

  private recordSeenMessage(id: string): void {
    this.seenMsgSet.add(id);
    this.seenMsgIds.push(id);
    while (this.seenMsgIds.length > MAX_SEEN_IDS) {
      const oldest = this.seenMsgIds.shift();
      if (oldest) this.seenMsgSet.delete(oldest);
    }
  }

  private async runLoop(abort: AbortController): Promise<void> {
    let nextTimeoutMs = 35_000;
    let consecutiveErrors = 0;

    while (!abort.signal.aborted && this.cb.getPersisted()) {
      const creds = this.cb.getPersisted()!;
      try {
        const resp = await getWechatUpdates({
          baseUrl: creds.baseUrl,
          token: creds.botToken,
          getUpdatesBuf: creds.syncBuf ?? '',
          timeoutMs: nextTimeoutMs,
          abortSignal: abort.signal,
          fetcher: this.fetcher,
        });
        if (abort.signal.aborted) break;

        if (resp.longpolling_timeout_ms && resp.longpolling_timeout_ms > 0) {
          nextTimeoutMs = resp.longpolling_timeout_ms;
        }

        const isApiErr =
          (resp.ret !== undefined && resp.ret !== 0) ||
          (resp.errcode !== undefined && resp.errcode !== 0);

        if (isApiErr) {
          const isStale = resp.errcode === STALE_TOKEN_ERRCODE || resp.ret === STALE_TOKEN_ERRCODE;
          if (isStale) {
            const msg = '微信登录会话已过期或超时（-14），若长时间未恢复请重新扫码绑定。';
            this.cb.setStatus({ state: 'paused', lastError: msg, message: msg });
            await sleep(STALE_PAUSE_MS, abort.signal);
            continue;
          }
          consecutiveErrors += 1;
          const errMsg = `微信轮询异常 (ret=${resp.ret ?? 0}, errcode=${resp.errcode ?? 0}): ${resp.errmsg || '未知错误'}`;
          if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
            this.cb.setStatus({ state: 'error', lastError: errMsg, message: errMsg });
            await sleep(20_000, abort.signal);
          } else {
            this.cb.setStatus({ lastError: errMsg });
            await sleep(2_500, abort.signal);
          }
          continue;
        }

        consecutiveErrors = 0;
        if (this.cb.getState() !== 'connected' || this.cb.getLastError() !== null) {
          this.cb.setStatus({
            state: 'connected',
            lastError: null,
            message: '个人微信已在线，可直接发文字/语音/图片遥控大白，也可接收提醒与 L3 审批。',
          });
        }

        if (typeof resp.get_updates_buf === 'string' && resp.get_updates_buf !== creds.syncBuf) {
          creds.syncBuf = resp.get_updates_buf;
          saveWechatState(creds);
        }

        for (const wireMsg of resp.msgs ?? []) {
          const parsed = extractInboundWechatMessage(wireMsg);
          if (!parsed) continue;
          if (this.seenMsgSet.has(parsed.messageId)) continue;
          this.recordSeenMessage(parsed.messageId);

          // /stop 等紧急中止指令跳过长轮询等待队列立即执行，防止被当前正在等待回复的长耗时任务阻塞
          if (isWechatUrgentControlCommand(parsed.text)) {
            void this.cb.onInbound(parsed).catch((err) => {
              console.warn('[dabai-wechat] 处理紧急控制指令失败:', err instanceof Error ? err.message : err);
            });
            continue;
          }

          // 串行排入队列处理，避免多条并发抢写同一微信会话
          this.processingQueue = this.processingQueue
            .then(() => this.cb.onInbound(parsed))
            .catch((err) => {
              console.warn('[dabai-wechat] 处理入站消息失败:', err instanceof Error ? err.message : err);
            });
        }
      } catch (err) {
        if (abort.signal.aborted) break;
        consecutiveErrors += 1;
        const errMsg = err instanceof Error ? err.message : '微信网络连接异常';
        if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
          this.cb.setStatus({
            state: 'error',
            lastError: errMsg,
            message: `微信连接暂时中断，正在自动重试：${errMsg}`,
          });
          await sleep(15_000, abort.signal);
        } else if (consecutiveErrors === 1) {
          // 长轮询单次连接回收/休眠唤醒抖动属正常现象，静默快速重连，避免误弹红条
          await sleep(1_500, abort.signal);
        } else {
          this.cb.setStatus({ lastError: `网络波动，正在自动重连：${errMsg}` });
          await sleep(2_500, abort.signal);
        }
      }
    }

    this.running = false;
  }
}
