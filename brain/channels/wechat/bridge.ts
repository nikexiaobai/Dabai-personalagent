import QRCode from 'qrcode';
import type {
  GlobalEvent,
  PromptAttachmentInput,
  SessionDetail,
  WechatBotStatus,
  WechatConnectionState,
} from '@dabai/shared';
import { sessionRuntime } from '../../session/runtime.ts';
import { sessionStore } from '../../storage/sessionStore.ts';
import { registerWechatPushAdapter } from '../dispatcher.ts';
import {
  clearWechatState,
  loadWechatState,
  maskWechatId,
  saveWechatState,
  type PersistedWechatState,
} from '../../vault/wechatStore.ts';
import {
  ILINK_QR_BASE_URL,
  STALE_TOKEN_ERRCODE,
  downloadWechatImage,
  extractInboundWechatMessage,
  fetchWechatQrCode,
  fetchWechatTypingTicket,
  formatMarkdownForWechat,
  getWechatUpdates,
  notifyWechatStart,
  notifyWechatStop,
  pollWechatQrStatus,
  sendWechatText,
  sendWechatTyping,
  type ParsedWechatInbound,
  type WechatFetcher,
} from './protocol.ts';

const QR_TTL_MS = 5 * 60_000;
const MAX_QR_REFRESH = 3;
const STALE_PAUSE_MS = 60_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 4;
const TURN_WAIT_TIMEOUT_MS = 180_000;
const MAX_SEEN_IDS = 200;

const APPROVE_RE = /^(批准|同意|放行|确认|通过|允许|approve|yes|ok)$/i;
const REJECT_RE = /^(拒绝|取消|不同意|驳回|不允许|reject|no)$/i;
const NEW_SESSION_RE = /^(\/new|新对话|开启新对话|重新开始)$/i;
const STOP_TASK_RE = /^(\/stop|停止|中止|别干了)$/i;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

export interface WechatBridgeDeps {
  fetcher?: WechatFetcher;
  emitGlobal?: (ev: GlobalEvent) => void;
  generateQrDataUrl?: (text: string) => Promise<string>;
}

/**
 * 个人微信 Bot（腾讯 iLink / ClawBot 协议）双向桥接器：
 * - 网页端扫码绑定 + IDC 自动跳转 + 数字配对码验证
 * - 后台长轮询收消息（文本 / 语音转写 / AES 解密图片）→ 驱动 Dabai SessionRuntime
 * - 远程 L3 高危审批闭环 + 主动推送通知（专项助手提醒 / 审批通知）
 */
export class WechatBotBridge {
  private readonly fetcher: WechatFetcher;
  private readonly emitGlobalFn: (ev: GlobalEvent) => void;
  private readonly generateQrDataUrl: (text: string) => Promise<string>;

  private persisted: PersistedWechatState | null = null;
  private state: WechatConnectionState = 'disconnected';
  private message = '尚未绑定个人微信，点击「扫码绑定」后用手机微信扫一扫即可启用双向对话。';
  private lastError: string | null = null;

  // 扫码登录运行态
  private qrAbort: AbortController | null = null;
  private qrDataUrl: string | null = null;
  private qrUrl: string | null = null;
  private qrExpiresAt: string | null = null;
  private verifyCodePrompt: string | null = null;
  private verifyCodeResolver: ((code: string) => void) | null = null;

  // 长轮询运行态
  private monitorAbort: AbortController | null = null;
  private monitorRunning = false;
  private readonly seenMsgIds: string[] = [];
  private readonly seenMsgSet = new Set<string>();
  private readonly typingTicketCache = new Map<string, { ticket: string; expiresAt: number }>();
  private processingQueue: Promise<void> = Promise.resolve();

  constructor(deps: WechatBridgeDeps = {}) {
    this.fetcher = deps.fetcher ?? fetch;
    this.emitGlobalFn = deps.emitGlobal ?? ((ev) => sessionRuntime.emitGlobalEvent(ev));
    this.generateQrDataUrl =
      deps.generateQrDataUrl ??
      ((url) => QRCode.toDataURL(url, { width: 280, margin: 2, color: { dark: '#1c1917', light: '#ffffff' } }));
    this.persisted = loadWechatState();
    if (this.persisted) {
      this.state = 'paused';
      this.message = '已检测到本地微信登录凭证，正在准备恢复在线...';
    }
  }

  getStatus(): WechatBotStatus {
    const p = this.persisted;
    return {
      state: this.state,
      connected: this.state === 'connected',
      botId: p?.botId ?? null,
      ownerUserIdMasked: maskWechatId(p?.ownerUserId),
      baseUrl: p?.baseUrl ?? null,
      qrDataUrl: this.qrDataUrl,
      qrUrl: this.qrUrl,
      qrExpiresAt: this.qrExpiresAt,
      verifyCodePrompt: this.verifyCodePrompt,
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

  private clearQrTransient(): void {
    this.qrDataUrl = null;
    this.qrUrl = null;
    this.qrExpiresAt = null;
    this.verifyCodePrompt = null;
    this.verifyCodeResolver = null;
  }

  private cancelLoginLoopOnly(): void {
    if (this.qrAbort) {
      this.qrAbort.abort();
      this.qrAbort = null;
    }
    if (this.verifyCodeResolver) {
      this.verifyCodeResolver('');
      this.verifyCodeResolver = null;
    }
    this.clearQrTransient();
  }

  private stopMonitorLoopOnly(): void {
    if (this.monitorAbort) {
      this.monitorAbort.abort();
      this.monitorAbort = null;
    }
    this.monitorRunning = false;
  }

  /**
   * 随 brain 启动自动恢复已登录的微信通道（免重扫）
   */
  async autoStart(): Promise<void> {
    this.persisted = loadWechatState();
    if (!this.persisted) {
      this.state = 'disconnected';
      this.message = '尚未绑定个人微信，点击「扫码绑定」即可启用微信双向对话。';
      return;
    }
    await this.startMonitor();
  }

  /**
   * 发起扫码登录：生成本地离线二维码并后台轮询手机扫码状态
   */
  async startLogin(): Promise<WechatBotStatus> {
    this.cancelLoginLoopOnly();
    this.lastError = null;

    const localTokens = this.persisted?.botToken ? [this.persisted.botToken] : [];
    const qr = await fetchWechatQrCode(localTokens, this.fetcher);
    const dataUrl = await this.generateQrDataUrl(qr.qrcode_img_content);

    const abort = new AbortController();
    this.qrAbort = abort;
    this.qrUrl = qr.qrcode_img_content;
    this.qrDataUrl = dataUrl;
    this.qrExpiresAt = new Date(Date.now() + QR_TTL_MS).toISOString();
    this.verifyCodePrompt = null;
    this.state = 'qr_ready';
    this.message = '请使用手机微信扫描下方二维码，并在手机上确认连接。';
    this.broadcastStatus();

    void this.runLoginPollLoop(qr.qrcode, abort);
    return this.getStatus();
  }

  /**
   * 前端提交手机微信上显示的数字配对码（need_verifycode 状态）
   */
  submitVerifyCode(rawCode: string): WechatBotStatus {
    const code = rawCode.trim();
    if (!code) throw new Error('请输入手机微信上显示的数字配对码');
    if (this.state !== 'need_verifycode' || !this.verifyCodeResolver) {
      throw new Error('当前未处于等待配对码状态，请重新扫码');
    }
    const resolver = this.verifyCodeResolver;
    this.verifyCodeResolver = null;
    this.verifyCodePrompt = null;
    this.state = 'scanned';
    this.message = '已提交配对码，正在校验连接...';
    this.broadcastStatus();
    resolver(code);
    return this.getStatus();
  }

  cancelLogin(): WechatBotStatus {
    this.cancelLoginLoopOnly();
    if (this.persisted && this.monitorRunning) {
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

  private async runLoginPollLoop(initialQrcode: string, abort: AbortController): Promise<void> {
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
            if (this.state !== 'scanned') {
              this.state = 'scanned';
              this.verifyCodePrompt = null;
              this.message = '已扫码！请在手机微信上点击「确认登录」。';
              this.broadcastStatus();
            }
            break;

          case 'scaned_but_redirect':
            if (resp.redirect_host) {
              pollBaseUrl = `https://${resp.redirect_host}`;
            }
            if (this.state !== 'scanned') {
              this.state = 'scanned';
              this.message = '已扫码，正在完成安全跳转验证...';
              this.broadcastStatus();
            }
            break;

          case 'need_verifycode': {
            const retrying = Boolean(pendingVerifyCode);
            this.state = 'need_verifycode';
            this.verifyCodePrompt = retrying
              ? '刚才输入的配对码不匹配，请重新输入手机微信上显示的数字：'
              : '请输入手机微信上显示的数字配对码，提交后即可完成绑定：';
            this.message = this.verifyCodePrompt;
            this.broadcastStatus();
            const submitted = await this.waitForVerifyCode(abort.signal);
            if (abort.signal.aborted || !submitted) return;
            pendingVerifyCode = submitted;
            continue;
          }

          case 'expired':
          case 'verify_code_blocked': {
            pendingVerifyCode = undefined;
            refreshCount += 1;
            if (refreshCount > MAX_QR_REFRESH) {
              this.clearQrTransient();
              this.state = this.persisted ? 'paused' : 'disconnected';
              this.lastError =
                resp.status === 'verify_code_blocked'
                  ? '配对码多次输入错误，登录流程已停止，请重新点击扫码绑定。'
                  : '二维码多次过期，请重新点击「扫码绑定」。';
              this.message = this.lastError;
              this.broadcastStatus();
              return;
            }
            const refreshed = await fetchWechatQrCode(
              this.persisted?.botToken ? [this.persisted.botToken] : [],
              this.fetcher,
            );
            qrcode = refreshed.qrcode;
            pollBaseUrl = ILINK_QR_BASE_URL;
            this.qrUrl = refreshed.qrcode_img_content;
            this.qrDataUrl = await this.generateQrDataUrl(refreshed.qrcode_img_content);
            this.qrExpiresAt = new Date(Date.now() + QR_TTL_MS).toISOString();
            this.verifyCodePrompt = null;
            this.state = 'qr_ready';
            this.message =
              resp.status === 'verify_code_blocked'
                ? '多次输入错误，已为你刷新二维码，请重新扫码。'
                : '二维码已自动刷新，请重新用微信扫描。';
            this.broadcastStatus();
            break;
          }

          case 'binded_redirect':
            this.clearQrTransient();
            if (this.persisted) {
              this.message = '该微信号已绑定过当前大白，正在恢复在线连接...';
              this.broadcastStatus();
              await this.startMonitor();
            } else {
              this.state = 'error';
              this.lastError = '微信提示该机器人已绑定但本地无凭证，请退出手机端插件后重试。';
              this.message = this.lastError;
              this.broadcastStatus();
            }
            return;

          case 'confirmed': {
            if (!resp.bot_token || !resp.ilink_bot_id) {
              throw new Error('微信登录已确认，但未返回完整的 bot_token 或 ilink_bot_id');
            }
            const now = new Date().toISOString();
            const prev = this.persisted;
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
            this.persisted = next;
            this.clearQrTransient();
            this.qrAbort = null;
            this.lastError = null;
            console.log(
              `[dabai-wechat] 扫码绑定成功 botId=${next.botId} owner=${maskWechatId(next.ownerUserId) ?? 'pending'}`,
            );
            await this.startMonitor();
            return;
          }
        }

        await sleep(1000, abort.signal);
      }

      if (!abort.signal.aborted) {
        this.clearQrTransient();
        this.state = this.persisted ? 'paused' : 'disconnected';
        this.lastError = '扫码登录超时，请重新点击「扫码绑定」。';
        this.message = this.lastError;
        this.broadcastStatus();
      }
    } catch (err) {
      if (abort.signal.aborted) return;
      this.clearQrTransient();
      this.state = 'error';
      this.lastError = err instanceof Error ? err.message : '微信扫码登录失败';
      this.message = this.lastError;
      this.broadcastStatus();
    }
  }

  /**
   * 启动后台长轮询消息监听
   */
  async startMonitor(): Promise<WechatBotStatus> {
    if (!this.persisted) {
      throw new Error('尚未扫码绑定个人微信，请先扫码登录');
    }
    this.stopMonitorLoopOnly();
    const abort = new AbortController();
    this.monitorAbort = abort;
    this.monitorRunning = true;
    this.state = 'connected';
    this.lastError = null;
    this.message = '个人微信已在线，可直接发文字/语音/图片遥控大白，也可接收提醒与 L3 审批。';
    this.broadcastStatus();

    const current = this.persisted;
    void notifyWechatStart(current.baseUrl, current.botToken, this.fetcher);
    void this.runMonitorLoop(abort);
    return this.getStatus();
  }

  private async runMonitorLoop(abort: AbortController): Promise<void> {
    let nextTimeoutMs = 35_000;
    let consecutiveErrors = 0;

    while (!abort.signal.aborted && this.persisted) {
      const creds = this.persisted;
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
            this.state = 'paused';
            this.lastError = '微信登录会话已过期或超时（-14），若长时间未恢复请重新扫码绑定。';
            this.message = this.lastError;
            this.broadcastStatus();
            await sleep(STALE_PAUSE_MS, abort.signal);
            continue;
          }
          consecutiveErrors += 1;
          this.lastError = `微信轮询异常 (ret=${resp.ret ?? 0}, errcode=${resp.errcode ?? 0}): ${resp.errmsg || '未知错误'}`;
          if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
            this.state = 'error';
            this.message = this.lastError;
            this.broadcastStatus();
            await sleep(20_000, abort.signal);
          } else {
            await sleep(2_500, abort.signal);
          }
          continue;
        }

        consecutiveErrors = 0;
        if (this.state !== 'connected') {
          this.state = 'connected';
          this.lastError = null;
          this.message = '个人微信已恢复在线。';
          this.broadcastStatus();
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

          // 串行排入队列处理，避免多条并发抢写同一微信会话
          this.processingQueue = this.processingQueue
            .then(() => this.handleInboundMessage(parsed))
            .catch((err) => {
              console.warn('[dabai-wechat] 处理入站消息失败:', err instanceof Error ? err.message : err);
            });
        }
      } catch (err) {
        if (abort.signal.aborted) break;
        consecutiveErrors += 1;
        this.lastError = err instanceof Error ? err.message : '微信网络连接异常';
        if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
          this.state = 'error';
          this.message = `微信连接暂时中断，正在自动重试：${this.lastError}`;
          this.broadcastStatus();
          await sleep(15_000, abort.signal);
        } else {
          await sleep(2_500, abort.signal);
        }
      }
    }

    this.monitorRunning = false;
  }

  private recordSeenMessage(id: string): void {
    this.seenMsgSet.add(id);
    this.seenMsgIds.push(id);
    while (this.seenMsgIds.length > MAX_SEEN_IDS) {
      const oldest = this.seenMsgIds.shift();
      if (oldest) this.seenMsgSet.delete(oldest);
    }
  }

  private ensureWechatSession(): string {
    const creds = this.persisted;
    if (creds?.sessionId && sessionStore.getDetail(creds.sessionId)) {
      return creds.sessionId;
    }
    const created = sessionRuntime.create('微信 · 大白');
    if (creds) {
      creds.sessionId = created.id;
      saveWechatState(creds);
    }
    this.broadcastStatus();
    return created.id;
  }

  private async sendReplyToUser(toUserId: string, rawText: string, explicitContextToken?: string): Promise<void> {
    const creds = this.persisted;
    if (!creds) throw new Error('微信未登录');
    const contextToken = explicitContextToken || creds.contextTokens?.[toUserId];
    const formatted = formatMarkdownForWechat(rawText) || '（操作已完成）';
    await sendWechatText({
      baseUrl: creds.baseUrl,
      token: creds.botToken,
      toUserId,
      text: formatted,
      contextToken,
      fetcher: this.fetcher,
    });
    creds.outboundCount = (creds.outboundCount ?? 0) + 1;
    creds.lastOutboundAt = new Date().toISOString();
    saveWechatState(creds);
    this.broadcastStatus();
  }

  private async getTypingTicket(userId: string, contextToken?: string): Promise<string | null> {
    const creds = this.persisted;
    if (!creds) return null;
    const cached = this.typingTicketCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) return cached.ticket;
    const ticket = await fetchWechatTypingTicket({
      baseUrl: creds.baseUrl,
      token: creds.botToken,
      userId,
      contextToken,
      fetcher: this.fetcher,
    });
    if (ticket) {
      this.typingTicketCache.set(userId, { ticket, expiresAt: Date.now() + 25 * 60_000 });
    }
    return ticket;
  }

  /**
   * 核心入站处理器（单测可直接调用验证全链路路由、主人白名单与 L3 远程审批）
   */
  async handleInboundMessage(inbound: ParsedWechatInbound): Promise<void> {
    const creds = this.persisted;
    if (!creds) return;

    // 1. 绑定与校验主人白名单（严防陌生人通过微信 Bot 操控本机 Mac）
    if (!creds.ownerUserId) {
      creds.ownerUserId = inbound.fromUserId;
    } else if (creds.ownerUserId !== inbound.fromUserId) {
      console.warn(`[dabai-wechat] 已拦截非绑定主人发来的消息 (${maskWechatId(inbound.fromUserId)})`);
      return;
    }

    // 2. 持久化最新 context_token 与收信统计
    if (inbound.contextToken) {
      creds.contextTokens = { ...(creds.contextTokens ?? {}), [inbound.fromUserId]: inbound.contextToken };
    }
    creds.inboundCount = (creds.inboundCount ?? 0) + 1;
    creds.lastInboundAt = new Date().toISOString();
    saveWechatState(creds);
    this.broadcastStatus();

    const trimmed = inbound.text.trim();
    const sessionId = this.ensureWechatSession();

    // 3. 快捷指令：新对话 / 停止任务
    if (NEW_SESSION_RE.test(trimmed)) {
      const created = sessionRuntime.create('微信 · 大白');
      creds.sessionId = created.id;
      saveWechatState(creds);
      this.broadcastStatus();
      await this.sendReplyToUser(
        inbound.fromUserId,
        '已为你开启一段全新的微信大白对话，直接发消息即可开始。',
        inbound.contextToken,
      );
      return;
    }

    if (STOP_TASK_RE.test(trimmed)) {
      const stopped = sessionRuntime.abort(sessionId);
      await this.sendReplyToUser(
        inbound.fromUserId,
        stopped ? '已立即停止当前任务。' : '当前没有正在运行中的任务。',
        inbound.contextToken,
      );
      return;
    }

    // 4. L3 高危审批快捷远程确认（优先检查当前微信会话，其次检查全局待审单）
    const pendingApproval =
      sessionStore.getPendingApprovalForSession(sessionId) ?? sessionRuntime.listPendingApprovals()[0] ?? null;

    if (pendingApproval && (APPROVE_RE.test(trimmed) || REJECT_RE.test(trimmed))) {
      const decision = APPROVE_RE.test(trimmed) ? 'approve' : 'reject';
      const targetSessionId = pendingApproval.sessionId;
      const beforeSnapshot = sessionStore.getDetail(targetSessionId);
      const prevCount = beforeSnapshot?.messages.length ?? 0;

      const typingTicket = await this.getTypingTicket(inbound.fromUserId, inbound.contextToken);
      if (typingTicket) {
        void sendWechatTyping({
          baseUrl: creds.baseUrl,
          token: creds.botToken,
          userId: inbound.fromUserId,
          typingTicket,
          typing: true,
          fetcher: this.fetcher,
        });
      }

      try {
        await sessionRuntime.resolveApproval(
          pendingApproval.id,
          decision,
          decision === 'approve' ? '主人在微信中远程批准' : '主人在微信中远程拒绝',
        );
        const reply = await this.waitForTurnFinish(targetSessionId, prevCount);
        await this.sendReplyToUser(
          inbound.fromUserId,
          reply || (decision === 'approve' ? '已批准并执行完成。' : '已拒绝该高危操作。'),
          inbound.contextToken,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '审批处理失败';
        await this.sendReplyToUser(inbound.fromUserId, `审批处理失败：${msg}`, inbound.contextToken);
      } finally {
        if (typingTicket) {
          void sendWechatTyping({
            baseUrl: creds.baseUrl,
            token: creds.botToken,
            userId: inbound.fromUserId,
            typingTicket,
            typing: false,
            fetcher: this.fetcher,
          });
        }
      }
      return;
    }

    // 5. 下载解密微信图片附件（最多 2 张，无缝喂给多模态模型）
    const attachments: PromptAttachmentInput[] = [];
    for (let i = 0; i < Math.min(inbound.images.length, 2); i += 1) {
      try {
        const img = await downloadWechatImage(inbound.images[i], this.fetcher);
        if (img) {
          attachments.push({
            name: `wechat-image-${i + 1}.${img.mimeType.split('/')[1] || 'jpg'}`,
            mimeType: img.mimeType,
            base64: img.base64,
          });
        }
      } catch {
        // 单张图片下载失败时继续处理文字部分
      }
    }

    const promptText = trimmed || (attachments.length > 0 ? '请查看我刚发来的微信图片并帮我处理。' : '');
    if (!promptText) return;

    const beforeDetail = sessionStore.getDetail(sessionId);
    const prevMsgCount = beforeDetail?.messages.length ?? 0;

    const typingTicket = await this.getTypingTicket(inbound.fromUserId, inbound.contextToken);
    if (typingTicket) {
      void sendWechatTyping({
        baseUrl: creds.baseUrl,
        token: creds.botToken,
        userId: inbound.fromUserId,
        typingTicket,
        typing: true,
        fetcher: this.fetcher,
      });
    }

    try {
      await sessionRuntime.prompt(
        sessionId,
        promptText,
        undefined,
        undefined,
        attachments.length ? attachments : undefined,
      );
      const reply = await this.waitForTurnFinish(sessionId, prevMsgCount);
      await this.sendReplyToUser(inbound.fromUserId, reply, inbound.contextToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '处理消息失败';
      await this.sendReplyToUser(inbound.fromUserId, `大白暂时没能处理这条消息：${msg}`, inbound.contextToken);
    } finally {
      if (typingTicket) {
        void sendWechatTyping({
          baseUrl: creds.baseUrl,
          token: creds.botToken,
          userId: inbound.fromUserId,
          typingTicket,
          typing: false,
          fetcher: this.fetcher,
        });
      }
    }
  }

  private waitForTurnFinish(sessionId: string, prevMsgCount: number): Promise<string> {
    return new Promise((resolve) => {
      let settled = false;
      let sawRunning = false;

      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        resolve(text);
      };

      const extractResultFromSession = (detail: SessionDetail): string => {
        if (detail.status === 'awaiting_approval' && detail.pendingApproval) {
          const apr = detail.pendingApproval;
          return [
            `⚠️ 需要你确认高危操作（${apr.riskTier}）`,
            `操作说明：${apr.summary}`,
            `工具：${apr.toolName}`,
            '',
            '请直接回复「批准」放行本次操作，或回复「拒绝」取消。',
          ].join('\n');
        }
        if (detail.status === 'waiting_screen_lease') {
          return '⏸️ 检测到你正在使用电脑屏幕，大白已自动暂停桌面操作。打开网页端点击「归还屏幕」可继续，或直接回复「停止」取消。';
        }
        const added = detail.messages.slice(prevMsgCount);
        const latestReply = [...added]
          .reverse()
          .find((m) => m.role === 'assistant' && m.content.trim().length > 0);
        if (latestReply) return latestReply.content.trim();
        if (detail.status === 'error') return '任务执行遇到异常，请打开网页端查看详细日志。';
        return '操作已完成。';
      };

      const checkDetail = (detail: SessionDetail) => {
        if (detail.status === 'running') {
          sawRunning = true;
          return;
        }
        const hasNewMessages = detail.messages.length > prevMsgCount;
        if (
          sawRunning ||
          hasNewMessages ||
          detail.status === 'awaiting_approval' ||
          detail.status === 'waiting_screen_lease' ||
          detail.status === 'error'
        ) {
          if (
            detail.status === 'completed' ||
            detail.status === 'idle' ||
            detail.status === 'awaiting_approval' ||
            detail.status === 'waiting_screen_lease' ||
            detail.status === 'error'
          ) {
            finish(extractResultFromSession(detail));
          }
        }
      };

      const timer = setTimeout(() => {
        const latest = sessionStore.getDetail(sessionId);
        finish(
          latest
            ? `${extractResultFromSession(latest)}\n\n（该任务耗时较长，仍在后台运行中，你可以稍后在网页端查看完整结果或回复「停止」。）`
            : '任务仍在后台执行中，请稍后查看结果。',
        );
      }, TURN_WAIT_TIMEOUT_MS);
      timer.unref?.();

      const unsubscribe = sessionRuntime.subscribe(sessionId, (ev) => {
        if (ev.type === 'session') {
          checkDetail(ev.session);
        } else if (ev.type === 'error') {
          finish(`执行异常：${ev.message}`);
        }
      });
    });
  }

  /**
   * 向已绑定的主人微信主动发送通知（定时提醒、L3 高危审批、连接测试）
   */
  async pushToOwner(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    const creds = this.persisted;
    if (!creds?.botToken) {
      return { ok: false, error: '尚未扫码绑定个人微信 Bot' };
    }
    if (!creds.ownerUserId) {
      return { ok: false, error: '尚未识别到你的微信会话，请先在微信里给大白发一句任意消息激活通道' };
    }
    const text = title.trim() ? `【${title.trim()}】\n\n${body.trim()}` : body.trim();
    try {
      await this.sendReplyToUser(creds.ownerUserId, text);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '微信消息推送失败' };
    }
  }

  /**
   * 退出登录并清除本地凭证
   */
  async logout(): Promise<WechatBotStatus> {
    this.cancelLoginLoopOnly();
    const prev = this.persisted;
    this.stopMonitorLoopOnly();
    if (prev) {
      await notifyWechatStop(prev.baseUrl, prev.botToken, this.fetcher);
    }
    clearWechatState();
    this.persisted = null;
    this.typingTicketCache.clear();
    this.state = 'disconnected';
    this.lastError = null;
    this.message = '已退出个人微信绑定，本地凭证已安全清除。';
    this.broadcastStatus();
    return this.getStatus();
  }

  /**
   * 进程退出时优雅停机（保留本地凭证，下次启动自动恢复在线）
   */
  async stop(): Promise<void> {
    this.cancelLoginLoopOnly();
    const prev = this.persisted;
    this.stopMonitorLoopOnly();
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
