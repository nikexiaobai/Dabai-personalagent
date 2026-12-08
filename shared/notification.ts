/** 外推通知通道 */

export type NotificationChannelId = 'wechat' | 'feishu' | 'telegram' | 'ntfy' | 'webhook';

export interface NotificationChannelInfo {
  id: NotificationChannelId;
  name: string;
  configured: boolean;
  hint: string;
}

export interface NotificationDispatchResult {
  channelId: NotificationChannelId;
  ok: boolean;
  error?: string;
}

export const VALID_NOTIFICATION_CHANNELS: readonly NotificationChannelId[] = [
  'wechat',
  'feishu',
  'telegram',
  'ntfy',
  'webhook',
];

export const NOTIFICATION_CHANNEL_LABELS: Record<NotificationChannelId, string> = {
  wechat: '个人微信',
  feishu: '飞书',
  telegram: 'Telegram',
  ntfy: 'ntfy',
  webhook: 'Webhook',
};
