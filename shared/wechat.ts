/** 个人微信 Bot 连接状态 */

export type WechatConnectionState =
  | 'disconnected'
  | 'qr_ready'
  | 'scanned'
  | 'need_verifycode'
  | 'connected'
  | 'paused'
  | 'error';

export interface WechatBotStatus {
  state: WechatConnectionState;
  connected: boolean;
  botId: string | null;
  ownerUserIdMasked: string | null;
  baseUrl: string | null;
  /** 仅扫码登录阶段存在，本地离线生成的二维码 DataURL（PNG） */
  qrDataUrl?: string | null;
  qrUrl?: string | null;
  qrExpiresAt?: string | null;
  /** 配对码提示（仅 need_verifycode 态） */
  verifyCodePrompt?: string | null;
  message: string;
  lastError?: string | null;
  sessionId?: string | null;
  inboundCount: number;
  outboundCount: number;
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  connectedAt?: string | null;
}
