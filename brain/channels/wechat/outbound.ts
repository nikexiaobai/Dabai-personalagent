import { saveWechatState, type PersistedWechatState } from '../../vault/wechatStore.ts';
import {
  fetchWechatTypingTicket,
  formatMarkdownForWechat,
  sendWechatText,
  sendWechatTyping,
  type WechatFetcher,
} from './protocol.ts';

export class WechatOutboundMessenger {
  private readonly typingTicketCache = new Map<string, { ticket: string; expiresAt: number }>();
  private readonly fetcher: WechatFetcher;
  private readonly getPersisted: () => PersistedWechatState | null;
  private readonly onStateChanged: () => void;

  constructor(
    fetcher: WechatFetcher,
    getPersisted: () => PersistedWechatState | null,
    onStateChanged: () => void,
  ) {
    this.fetcher = fetcher;
    this.getPersisted = getPersisted;
    this.onStateChanged = onStateChanged;
  }

  clearCache(): void {
    this.typingTicketCache.clear();
  }

  async sendReply(toUserId: string, rawText: string, explicitContextToken?: string): Promise<void> {
    const creds = this.getPersisted();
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
    this.onStateChanged();
  }

  async pushToOwner(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    const creds = this.getPersisted();
    if (!creds?.botToken) {
      return { ok: false, error: '尚未扫码绑定个人微信 Bot' };
    }
    if (!creds.ownerUserId) {
      return { ok: false, error: '尚未识别到你的微信会话，请先在微信里给大白发一句任意消息激活通道' };
    }
    const text = title.trim() ? `【${title.trim()}】\n\n${body.trim()}` : body.trim();
    try {
      await this.sendReply(creds.ownerUserId, text);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '微信消息推送失败' };
    }
  }

  async withTyping<T>(userId: string, contextToken: string | undefined, task: () => Promise<T>): Promise<T> {
    const creds = this.getPersisted();
    const typingTicket = creds ? await this.getTypingTicket(creds, userId, contextToken) : null;
    if (creds && typingTicket) {
      void sendWechatTyping({
        baseUrl: creds.baseUrl,
        token: creds.botToken,
        userId,
        typingTicket,
        typing: true,
        fetcher: this.fetcher,
      });
    }
    try {
      return await task();
    } finally {
      if (creds && typingTicket) {
        void sendWechatTyping({
          baseUrl: creds.baseUrl,
          token: creds.botToken,
          userId,
          typingTicket,
          typing: false,
          fetcher: this.fetcher,
        });
      }
    }
  }

  private async getTypingTicket(
    creds: PersistedWechatState,
    userId: string,
    contextToken?: string,
  ): Promise<string | null> {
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
}
