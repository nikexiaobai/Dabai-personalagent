import { createHmac } from 'node:crypto';
import type {
  NotificationChannelId,
  NotificationChannelInfo,
  NotificationDispatchResult,
} from '@dabai/shared';
import { getNotificationVaultConfig, type NotificationVaultConfig } from '../vault/secrets.ts';

export interface NotificationPayload {
  title: string;
  body: string;
  eventType: 'scheduled_reminder' | 'approval_requested' | 'test';
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  createdAt?: string;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface WechatPushAdapter {
  isReady: () => boolean;
  push: (title: string, body: string) => Promise<{ ok: boolean; error?: string }>;
}

let wechatPushAdapter: WechatPushAdapter | null = null;

export function registerWechatPushAdapter(adapter: WechatPushAdapter | null): void {
  wechatPushAdapter = adapter;
}

const SEND_TIMEOUT_MS = 8_000;

/**
 * 飞书自定义机器人签名校验算法（HMAC-SHA256，key = "{timestamp}\n{secret}"，空消息体）
 */
export function signFeishuWebhook(timestampSec: number, secret: string): string {
  return createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest('base64');
}

export function listNotificationChannels(
  cfg: NotificationVaultConfig = getNotificationVaultConfig(),
): NotificationChannelInfo[] {
  return [
    {
      id: 'wechat',
      name: '个人微信 Bot',
      configured: Boolean(wechatPushAdapter?.isReady()),
      hint: '在上方「个人微信 Bot」面板扫码绑定后自动启用，支持提醒推送与微信远程审批',
    },
    {
      id: 'feishu',
      name: '飞书机器人',
      configured: Boolean(cfg.feishuWebhookUrl),
      hint: '配置 FEISHU_WEBHOOK_URL（可选 FEISHU_WEBHOOK_SECRET 签名）',
    },
    {
      id: 'telegram',
      name: 'Telegram Bot',
      configured: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
      hint: '配置 TELEGRAM_BOT_TOKEN 与 TELEGRAM_CHAT_ID',
    },
    {
      id: 'ntfy',
      name: 'ntfy 手机推送',
      configured: Boolean(cfg.ntfyTopicUrl),
      hint: '免账号安卓/桌面推送：配置 NTFY_TOPIC_URL（可选 NTFY_TOKEN）',
    },
    {
      id: 'webhook',
      name: '自定义 Webhook',
      configured: Boolean(cfg.customWebhookUrl),
      hint: '配置 CUSTOM_WEBHOOK_URL（可选 CUSTOM_WEBHOOK_TOKEN）',
    },
  ];
}

function assertHttpUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} 不是有效的 URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} 仅支持 http/https 协议`);
  }
  return parsed.toString();
}

async function sendToChannel(
  channelId: NotificationChannelId,
  payload: NotificationPayload,
  cfg: NotificationVaultConfig,
  fetcher: FetchLike,
): Promise<NotificationDispatchResult> {
  const createdAt = payload.createdAt ?? new Date().toISOString();
  const safeBody = payload.body.trim().slice(0, 1800);
  const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);

  try {
    if (channelId === 'wechat') {
      if (!wechatPushAdapter?.isReady()) {
        return { channelId, ok: false, error: '尚未扫码绑定个人微信 Bot' };
      }
      const res = await wechatPushAdapter.push(payload.title, safeBody);
      return res.ok ? { channelId, ok: true } : { channelId, ok: false, error: res.error || '微信推送失败' };
    }

    if (channelId === 'feishu') {
      if (!cfg.feishuWebhookUrl) return { channelId, ok: false, error: '未配置 FEISHU_WEBHOOK_URL' };
      const url = assertHttpUrl(cfg.feishuWebhookUrl, 'FEISHU_WEBHOOK_URL');
      const bodyObj: Record<string, unknown> = {
        msg_type: 'text',
        content: { text: `${payload.title}\n\n${safeBody}` },
      };
      if (cfg.feishuWebhookSecret) {
        const ts = Math.floor(Date.now() / 1000);
        bodyObj.timestamp = String(ts);
        bodyObj.sign = signFeishuWebhook(ts, cfg.feishuWebhookSecret);
      }
      const res = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal,
      });
      if (!res.ok) return { channelId, ok: false, error: `飞书推送失败 (${res.status})` };
      return { channelId, ok: true };
    }

    if (channelId === 'telegram') {
      if (!cfg.telegramBotToken || !cfg.telegramChatId) {
        return { channelId, ok: false, error: '未配置 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID' };
      }
      const url = `https://api.telegram.org/bot${encodeURIComponent(cfg.telegramBotToken)}/sendMessage`;
      const res = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cfg.telegramChatId,
          text: `${payload.title}\n\n${safeBody}`,
          disable_web_page_preview: true,
        }),
        signal,
      });
      if (!res.ok) return { channelId, ok: false, error: `Telegram 推送失败 (${res.status})` };
      return { channelId, ok: true };
    }

    if (channelId === 'ntfy') {
      if (!cfg.ntfyTopicUrl) return { channelId, ok: false, error: '未配置 NTFY_TOPIC_URL' };
      const url = assertHttpUrl(cfg.ntfyTopicUrl, 'NTFY_TOPIC_URL');
      const headers: Record<string, string> = {
        'Content-Type': 'text/plain; charset=utf-8',
        Title: 'Dabai',
        Priority: payload.eventType === 'approval_requested' ? '4' : '3',
        Tags: payload.eventType === 'approval_requested' ? 'warning' : 'bell',
      };
      if (cfg.ntfyToken) headers.Authorization = `Bearer ${cfg.ntfyToken}`;
      const res = await fetcher(url, {
        method: 'POST',
        headers,
        body: `${payload.title}\n\n${safeBody}`,
        signal,
      });
      if (!res.ok) return { channelId, ok: false, error: `ntfy 推送失败 (${res.status})` };
      return { channelId, ok: true };
    }

    if (channelId === 'webhook') {
      if (!cfg.customWebhookUrl) return { channelId, ok: false, error: '未配置 CUSTOM_WEBHOOK_URL' };
      const url = assertHttpUrl(cfg.customWebhookUrl, 'CUSTOM_WEBHOOK_URL');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.customWebhookToken) headers.Authorization = `Bearer ${cfg.customWebhookToken}`;
      const res = await fetcher(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: payload.title,
          body: safeBody,
          eventType: payload.eventType,
          agentId: payload.agentId ?? null,
          agentName: payload.agentName ?? null,
          sessionId: payload.sessionId ?? null,
          createdAt,
        }),
        signal,
      });
      if (!res.ok) return { channelId, ok: false, error: `Webhook 推送失败 (${res.status})` };
      return { channelId, ok: true };
    }

    return { channelId, ok: false, error: `未知通知通道：${String(channelId)}` };
  } catch (err) {
    return {
      channelId,
      ok: false,
      error: err instanceof Error ? err.message : '推送请求异常',
    };
  }
}

/**
 * 并发外推通知（单通道失败互不阻塞，绝不影响主流程）
 */
export async function dispatchNotifications(
  channelIds: readonly NotificationChannelId[],
  payload: NotificationPayload,
  options?: { config?: NotificationVaultConfig; fetcher?: FetchLike },
): Promise<NotificationDispatchResult[]> {
  const unique = [...new Set(channelIds)];
  if (unique.length === 0) return [];
  const cfg = options?.config ?? getNotificationVaultConfig();
  const fetcher = options?.fetcher ?? fetch;

  const results = await Promise.all(unique.map((id) => sendToChannel(id, payload, cfg, fetcher)));
  for (const r of results) {
    if (!r.ok) {
      console.warn(`[dabai-channels] 通道 ${r.channelId} 发送失败: ${r.error}`);
    }
  }
  return results;
}
