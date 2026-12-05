import QRCode from 'qrcode';
import type { GlobalEvent, WechatBotStatus, WechatConnectionState } from '@dabai/shared';
import { sessionRuntime } from '../../session/runtime.ts';
import { registerWechatPushAdapter } from '../dispatcher.ts';
import {
  clearWechatState,
  loadWechatState,
  maskWechatId,
  type PersistedWechatState,
} from '../../vault/wechatStore.ts';
import { handleWechatInbound } from './inboundHandler.ts';
import { WechatLoginFlow } from './loginFlow.ts';
import { WechatMonitor } from './monitor.ts';
import { WechatOutboundMessenger } from './outbound.ts';
import { notifyWechatStop, type ParsedWechatInbound, type WechatFetcher } from './protocol.ts';

export interface WechatBridgeDeps {
  fetcher?: WechatFetcher;
  emitGlobal?: (ev: GlobalEvent) => void;
  generateQrDataUrl?: (text: string) => Promise<string>;
}

/**
 * 个人微信 Bot（腾讯 iLink / ClawBot 协议）双向桥接器门面：
 * - 扫码登录状态机交由 loginFlow.ts
 * - 后台长轮询与去重队列交由 monitor.ts
 * - 入站指令与会话桥接交由 inboundHandler.ts
 * - 出站发送、输入态与主动推送交由 outbound.ts
 */
export class WechatBotBridge {
  private readonly fetcher: WechatFetcher;
  private readonly emitGlobalFn: (ev: GlobalEvent) => void;
  private readonly loginFlow: WechatLoginFlow;
  private readonly monitor: WechatMonitor;
  private readonly outbound: WechatOutboundMessenger;

  private persisted: PersistedWechatState | null = null;
  private state: WechatConnectionState = 'disconnected';
  private message = '尚未绑定个人微信，点击「扫码绑定」后用手机微信扫一扫即可启用双向对话。';
  private lastError: string | null = null;

  constructor(deps: WechatBridgeDeps = {}) {
    this.fetcher = deps.fetcher ?? fetch;
    this.emitGlobalFn = deps.emitGlobal ?? ((ev) => sessionRuntime.emitGlobalEvent(ev));
    const generateQrDataUrl =
      deps.generateQrDataUrl ??
      ((url: string) => QRCode.toDataURL(url, { width: 280, margin: 2, color: { dark: '#1c1917', light: '#ffffff' } }));

    this.persisted = loadWechatState();
    if (this.persisted) {
      this.state = 'paused';
      this.message = '已检测到本地微信登录凭证，正在准备恢复在线...';
    }

    this.outbound = new WechatOutboundMessenger(
      this.fetcher,
      () => this.persisted,
      () => this.broadcastStatus(),
    );

    const setStatus = (patch: { state?: WechatConnectionState; message?: string; lastError?: string | null }) => {
      if (patch.state !== undefined) this.state = patch.state;
      if (patch.message !== undefined) this.message = patch.message;
      if (patch.lastError !== undefined) this.lastError = patch.lastError;
      this.broadcastStatus();
    };

    this.loginFlow = new WechatLoginFlow(this.fetcher, generateQrDataUrl, {
      getPersisted: () => this.persisted,
      setPersisted: (next) => {
        this.persisted = next;
      },
      getState: () => this.state,
      setStatus,
      onMonitorRequested: async () => {
        await this.startMonitor();
      },
    });

    this.monitor = new WechatMonitor(this.fetcher, {
      getPersisted: () => this.persisted,
      getState: () => this.state,
      getLastError: () => this.lastError,
      setStatus,
      onInbound: (inbound) => this.handleInboundMessage(inbound),
    });
  }

  getStatus(): WechatBotStatus {
    const p = this.persisted;
    const qr = this.loginFlow.getTransient();
    return {
      state: this.state,
      connected: this.state === 'connected',
      botId: p?.botId ?? null,
      ownerUserIdMasked: maskWechatId(p?.ownerUserId),
      baseUrl: p?.baseUrl ?? null,
      qrDataUrl: qr.qrDataUrl,
      qrUrl: qr.qrUrl,
      qrExpiresAt: qr.qrExpiresAt,
      verifyCodePrompt: qr.verifyCodePrompt,
      message: this.message,
      lastError: this.lastError,
      sessionId: p?.sessionId ?? null,
      inboundCount: p?.inboundCount ?? 0,
      outboundCount: p?.outboundCount ?? 0,
      lastInboundAt: p?.lastInboundAt ?? null,
      lastOutboundAt: p?.lastOutboundAt ?? null,
      connectedAt: p?.connectedAt ?? null,
    };
  }

  isPushReady(): boolean {
    const p = this.persisted;
    if (!p?.botToken || !p.ownerUserId) return false;
    return this.state === 'connected' || this.state === 'paused';
  }

  private broadcastStatus(): void {
    this.emitGlobalFn({ type: 'wechat_status_changed', status: this.getStatus() });
  }

  async autoStart(): Promise<void> {
    this.persisted = loadWechatState();
    if (!this.persisted) {
      this.state = 'disconnected';
      this.message = '尚未绑定个人微信，点击「扫码绑定」即可启用微信双向对话。';
      return;
    }
    await this.startMonitor();
  }

  async startLogin(): Promise<WechatBotStatus> {
    await this.loginFlow.start();
    return this.getStatus();
  }

  submitVerifyCode(rawCode: string): WechatBotStatus {
    this.loginFlow.submitVerifyCode(rawCode);
    return this.getStatus();
  }

  cancelLogin(): WechatBotStatus {
    this.loginFlow.cancelLoopOnly();
    if (this.persisted && this.monitor.isRunning()) {
      this.state = 'connected';
      this.message = '微信 Bot 在线运行中，随时可在微信里发消息遥控大白。';
    } else if (this.persisted) {
      this.state = 'paused';
      this.message = '已取消重新扫码，本地仍保留上次登录凭证，可点击「重新连接」。';
    } else {
      this.state = 'disconnected';
      this.message = '已取消扫码登录。';
    }
    this.broadcastStatus();
    return this.getStatus();
  }

  async startMonitor(): Promise<WechatBotStatus> {
    this.monitor.start();
    return this.getStatus();
  }

  async handleInboundMessage(inbound: ParsedWechatInbound): Promise<void> {
    await handleWechatInbound(inbound, {
      fetcher: this.fetcher,
      outbound: this.outbound,
      getPersisted: () => this.persisted,
      broadcastStatus: () => this.broadcastStatus(),
    });
  }

  async pushToOwner(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    return this.outbound.pushToOwner(title, body);
  }

  async logout(): Promise<WechatBotStatus> {
    this.loginFlow.cancelLoopOnly();
    const prev = this.persisted;
    this.monitor.stop();
    if (prev) {
      await notifyWechatStop(prev.baseUrl, prev.botToken, this.fetcher);
    }
    clearWechatState();
    this.persisted = null;
    this.outbound.clearCache();
    this.state = 'disconnected';
    this.lastError = null;
    this.message = '已退出个人微信绑定，本地凭证已安全清除。';
    this.broadcastStatus();
    return this.getStatus();
  }

  async stop(): Promise<void> {
    this.loginFlow.cancelLoopOnly();
    const prev = this.persisted;
    this.monitor.stop();
    if (prev) {
      await notifyWechatStop(prev.baseUrl, prev.botToken, this.fetcher);
    }
  }
}

export const wechatBridge = new WechatBotBridge();

registerWechatPushAdapter({
  isReady: () => wechatBridge.isPushReady(),
  push: (title, body) => wechatBridge.pushToOwner(title, body),
});
