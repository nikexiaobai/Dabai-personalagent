import type { WechatConnectionState } from '@dabai/shared';
import {
  maskWechatId,
  saveWechatState,
  type PersistedWechatState,
} from '../../vault/wechatStore.ts';
import {
  ILINK_QR_BASE_URL,
  fetchWechatQrCode,
  pollWechatQrStatus,
  type WechatFetcher,
} from './protocol.ts';
import { MAX_QR_REFRESH, QR_TTL_MS, sleep } from './utils.ts';

export interface LoginTransientSnapshot {
  qrDataUrl: string | null;
  qrUrl: string | null;
  qrExpiresAt: string | null;
  verifyCodePrompt: string | null;
}

export interface WechatLoginFlowCallbacks {
  getPersisted: () => PersistedWechatState | null;
  setPersisted: (next: PersistedWechatState) => void;
  getState: () => WechatConnectionState;
  setStatus: (patch: { state?: WechatConnectionState; message?: string; lastError?: string | null }) => void;
  onMonitorRequested: () => Promise<void>;
}

/**
 * 微信扫码登录状态机：
 * 负责二维码生成/刷新、IDC 重定向、数字配对码交互等待与最终凭证持久化
 */
export class WechatLoginFlow {
  private qrAbort: AbortController | null = null;
  private qrDataUrl: string | null = null;
  private qrUrl: string | null = null;
  private qrExpiresAt: string | null = null;
  private verifyCodePrompt: string | null = null;
  private verifyCodeResolver: ((code: string) => void) | null = null;

  private readonly fetcher: WechatFetcher;
  private readonly generateQrDataUrl: (text: string) => Promise<string>;
  private readonly cb: WechatLoginFlowCallbacks;

  constructor(
    fetcher: WechatFetcher,
    generateQrDataUrl: (text: string) => Promise<string>,
    cb: WechatLoginFlowCallbacks,
  ) {
    this.fetcher = fetcher;
    this.generateQrDataUrl = generateQrDataUrl;
    this.cb = cb;
  }

  getTransient(): LoginTransientSnapshot {
    return {
      qrDataUrl: this.qrDataUrl,
      qrUrl: this.qrUrl,
      qrExpiresAt: this.qrExpiresAt,
      verifyCodePrompt: this.verifyCodePrompt,
    };
  }

  private clearTransient(): void {
    this.qrDataUrl = null;
    this.qrUrl = null;
    this.qrExpiresAt = null;
    this.verifyCodePrompt = null;
    this.verifyCodeResolver = null;
  }

  cancelLoopOnly(): void {
    if (this.qrAbort) {
      this.qrAbort.abort();
      this.qrAbort = null;
    }
    if (this.verifyCodeResolver) {
      this.verifyCodeResolver('');
      this.verifyCodeResolver = null;
    }
    this.clearTransient();
  }

  async start(): Promise<void> {
    this.cancelLoopOnly();

    const persisted = this.cb.getPersisted();
    const localTokens = persisted?.botToken ? [persisted.botToken] : [];
    const qr = await fetchWechatQrCode(localTokens, this.fetcher);
    const dataUrl = await this.generateQrDataUrl(qr.qrcode_img_content);

    const abort = new AbortController();
    this.qrAbort = abort;
    this.qrUrl = qr.qrcode_img_content;
    this.qrDataUrl = dataUrl;
    this.qrExpiresAt = new Date(Date.now() + QR_TTL_MS).toISOString();
    this.verifyCodePrompt = null;
    this.cb.setStatus({
      state: 'qr_ready',
      lastError: null,
      message: '请使用手机微信扫描下方二维码，并在手机上确认连接。',
    });

    void this.runPollLoop(qr.qrcode, abort);
  }

  submitVerifyCode(rawCode: string): void {
    const code = rawCode.trim();
    if (!code) throw new Error('请输入手机微信上显示的数字配对码');
    if (this.cb.getState() !== 'need_verifycode' || !this.verifyCodeResolver) {
      throw new Error('当前未处于等待配对码状态，请重新扫码');
    }
    const resolver = this.verifyCodeResolver;
    this.verifyCodeResolver = null;
    this.verifyCodePrompt = null;
    this.cb.setStatus({ state: 'scanned', message: '已提交配对码，正在校验连接...' });
    resolver(code);
  }

  private waitForVerifyCode(signal: AbortSignal): Promise<string> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve('');
        return;
      }
      const onAbort = () => {
        this.verifyCodeResolver = null;
        resolve('');
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.verifyCodeResolver = (code: string) => {
        signal.removeEventListener('abort', onAbort);
        resolve(code);
      };
    });
  }

  private async runPollLoop(initialQrcode: string, abort: AbortController): Promise<void> {
    let qrcode = initialQrcode;
    let pollBaseUrl = ILINK_QR_BASE_URL;
    let pendingVerifyCode: string | undefined;
    let refreshCount = 1;
    const deadline = Date.now() + 8 * 60_000;

    try {
      while (!abort.signal.aborted && Date.now() < deadline) {
        const resp = await pollWechatQrStatus({
          baseUrl: pollBaseUrl,
          qrcode,
          verifyCode: pendingVerifyCode,
          abortSignal: abort.signal,
          fetcher: this.fetcher,
        });
        if (abort.signal.aborted) return;

        switch (resp.status) {
          case 'wait':
            break;

          case 'scaned':
            pendingVerifyCode = undefined;
            if (this.cb.getState() !== 'scanned') {
              this.verifyCodePrompt = null;
              this.cb.setStatus({
                state: 'scanned',
                message: '已扫码！请在手机微信上点击「确认登录」。',
              });
            }
            break;

          case 'scaned_but_redirect':
            if (resp.redirect_host) {
              pollBaseUrl = `https://${resp.redirect_host}`;
            }
            if (this.cb.getState() !== 'scanned') {
              this.cb.setStatus({
                state: 'scanned',
                message: '已扫码，正在完成安全跳转验证...',
              });
            }
            break;

          case 'need_verifycode': {
            const retrying = Boolean(pendingVerifyCode);
            this.verifyCodePrompt = retrying
              ? '刚才输入的配对码不匹配，请重新输入手机微信上显示的数字：'
              : '请输入手机微信上显示的数字配对码，提交后即可完成绑定：';
            this.cb.setStatus({ state: 'need_verifycode', message: this.verifyCodePrompt });
            const submitted = await this.waitForVerifyCode(abort.signal);
            if (abort.signal.aborted || !submitted) return;
            pendingVerifyCode = submitted;
            continue;
          }

          case 'expired':
          case 'verify_code_blocked': {
            pendingVerifyCode = undefined;
            refreshCount += 1;
            const persisted = this.cb.getPersisted();
            if (refreshCount > MAX_QR_REFRESH) {
              this.clearTransient();
              const msg =
                resp.status === 'verify_code_blocked'
                  ? '配对码多次输入错误，登录流程已停止，请重新点击扫码绑定。'
                  : '二维码多次过期，请重新点击「扫码绑定」。';
              this.cb.setStatus({
                state: persisted ? 'paused' : 'disconnected',
                lastError: msg,
                message: msg,
              });
              return;
            }
            const refreshed = await fetchWechatQrCode(
              persisted?.botToken ? [persisted.botToken] : [],
              this.fetcher,
            );
            qrcode = refreshed.qrcode;
            pollBaseUrl = ILINK_QR_BASE_URL;
            this.qrUrl = refreshed.qrcode_img_content;
            this.qrDataUrl = await this.generateQrDataUrl(refreshed.qrcode_img_content);
            this.qrExpiresAt = new Date(Date.now() + QR_TTL_MS).toISOString();
            this.verifyCodePrompt = null;
            this.cb.setStatus({
              state: 'qr_ready',
              message:
                resp.status === 'verify_code_blocked'
                  ? '多次输入错误，已为你刷新二维码，请重新扫码。'
                  : '二维码已自动刷新，请重新用微信扫描。',
            });
            break;
          }

          case 'binded_redirect':
            this.clearTransient();
            if (this.cb.getPersisted()) {
              this.cb.setStatus({ message: '该微信号已绑定过当前大白，正在恢复在线连接...' });
              await this.cb.onMonitorRequested();
            } else {
              const errMsg = '微信提示该机器人已绑定但本地无凭证，请退出手机端插件后重试。';
              this.cb.setStatus({ state: 'error', lastError: errMsg, message: errMsg });
            }
            return;

          case 'confirmed': {
            if (!resp.bot_token || !resp.ilink_bot_id) {
              throw new Error('微信登录已确认，但未返回完整的 bot_token 或 ilink_bot_id');
            }
            const now = new Date().toISOString();
            const prev = this.cb.getPersisted();
            const next: PersistedWechatState = {
              botToken: resp.bot_token.trim(),
              botId: resp.ilink_bot_id.trim(),
              baseUrl: (resp.baseurl?.trim() || ILINK_QR_BASE_URL).replace(/\/+$/, ''),
              ownerUserId: resp.ilink_user_id?.trim() || prev?.ownerUserId,
              syncBuf: prev?.botId === resp.ilink_bot_id.trim() ? prev.syncBuf || '' : '',
              contextTokens: prev?.botId === resp.ilink_bot_id.trim() ? prev.contextTokens || {} : {},
              sessionId: prev?.sessionId,
              inboundCount: prev?.inboundCount ?? 0,
              outboundCount: prev?.outboundCount ?? 0,
              lastInboundAt: prev?.lastInboundAt ?? null,
              lastOutboundAt: prev?.lastOutboundAt ?? null,
              connectedAt: now,
            };
            saveWechatState(next);
            this.cb.setPersisted(next);
            this.clearTransient();
            this.qrAbort = null;
            this.cb.setStatus({ lastError: null });
            console.log(
              `[dabai-wechat] 扫码绑定成功 botId=${next.botId} owner=${maskWechatId(next.ownerUserId) ?? 'pending'}`,
            );
            await this.cb.onMonitorRequested();
            return;
          }
        }

        await sleep(1000, abort.signal);
      }

      if (!abort.signal.aborted) {
        this.clearTransient();
        const msg = '扫码登录超时，请重新点击「扫码绑定」。';
        this.cb.setStatus({
          state: this.cb.getPersisted() ? 'paused' : 'disconnected',
          lastError: msg,
          message: msg,
        });
      }
    } catch (err) {
      if (abort.signal.aborted) return;
      this.clearTransient();
      const msg = err instanceof Error ? err.message : '微信扫码登录失败';
      this.cb.setStatus({ state: 'error', lastError: msg, message: msg });
    }
  }
}
