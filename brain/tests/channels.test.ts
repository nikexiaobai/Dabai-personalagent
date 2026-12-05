import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  dispatchNotifications,
  listNotificationChannels,
  signFeishuWebhook,
} from '../channels/dispatcher.ts';
import type { NotificationVaultConfig } from '../vault/secrets.ts';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-channels-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');
const { sessionStore } = await import('../storage/sessionStore.ts');

function fullConfig(): NotificationVaultConfig {
  return {
    feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
    feishuWebhookSecret: 'sec-123',
    telegramBotToken: '12345:abc',
    telegramChatId: '987654',
    ntfyTopicUrl: 'https://ntfy.sh/dabai-test-topic',
    ntfyToken: 'tk_ntfy',
    customWebhookUrl: 'https://example.com/hook',
    customWebhookToken: 'tk_hook',
  };
}

describe('channels 外推通知通道与密钥隔离', () => {
  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('listNotificationChannels 只返回脱敏状态，不泄露明文密钥或 URL', () => {
    const cfg = fullConfig();
    const list = listNotificationChannels(cfg);
    assert.equal(list.length, 5);
    assert.ok(list.some((ch) => ch.id === 'wechat'));
    assert.ok(list.filter((ch) => ch.id !== 'wechat').every((ch) => ch.configured === true));
    const serialized = JSON.stringify(list);
    assert.ok(!serialized.includes('sec-123'));
    assert.ok(!serialized.includes('12345:abc'));
    assert.ok(!serialized.includes('tk_ntfy'));
    assert.ok(!serialized.includes('test-hook'));
  });

  it('飞书 HMAC-SHA256 签名输出稳定 Base64', () => {
    const s1 = signFeishuWebhook(1700000000, 'my-secret');
    const s2 = signFeishuWebhook(1700000000, 'my-secret');
    const s3 = signFeishuWebhook(1700000001, 'my-secret');
    assert.equal(s1, s2);
    assert.notEqual(s1, s3);
    assert.match(s1, /^[A-Za-z0-9+/=]{40,}$/);
  });

  it('并发分发支持飞书/Telegram/ntfy/Webhook，单通道失败不阻塞其他通道', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        headers: (init?.headers as Record<string, string>) ?? {},
        body: String(init?.body ?? ''),
      });
      if (url.includes('telegram.org')) {
        return new Response('bad gateway', { status: 502 });
      }
      return new Response('ok', { status: 200 });
    };

    const results = await dispatchNotifications(
      ['feishu', 'telegram', 'ntfy', 'webhook'],
      {
        title: '早间闹钟助手 发来提醒',
        body: '今日优先推进 Dabai Phase 2',
        eventType: 'scheduled_reminder',
        agentId: 'agent-1',
        agentName: '早间闹钟助手',
        sessionId: 's-1',
      },
      { config: fullConfig(), fetcher: mockFetch },
    );

    assert.equal(results.length, 4);
    assert.equal(results.find((r) => r.channelId === 'feishu')?.ok, true);
    assert.equal(results.find((r) => r.channelId === 'telegram')?.ok, false);
    assert.equal(results.find((r) => r.channelId === 'ntfy')?.ok, true);
    assert.equal(results.find((r) => r.channelId === 'webhook')?.ok, true);

    const feishuBody = JSON.parse(calls.find((c) => c.url.includes('feishu'))!.body) as Record<string, unknown>;
    assert.equal(feishuBody.msg_type, 'text');
    assert.ok(typeof feishuBody.sign === 'string' && feishuBody.sign.length > 20);

    const ntfyCall = calls.find((c) => c.url.includes('ntfy.sh'))!;
    assert.equal(ntfyCall.headers.Authorization, 'Bearer tk_ntfy');

    const webhookCall = calls.find((c) => c.url.includes('example.com/hook'))!;
    assert.equal(webhookCall.headers.Authorization, 'Bearer tk_hook');
    const hookPayload = JSON.parse(webhookCall.body) as Record<string, unknown>;
    assert.equal(hookPayload.eventType, 'scheduled_reminder');
  });

  it('Agent 角色可持久化并更新 notifyChannels 列表', () => {
    const created = sessionStore.createAgent({
      name: '提醒测试助手',
      systemPrompt: 'test',
      notifyChannels: ['feishu', 'ntfy', 'feishu'],
    });
    assert.deepEqual(created.notifyChannels, ['feishu', 'ntfy']);

    const updated = sessionStore.updateAgent(created.id, { notifyChannels: ['telegram'] });
    assert.deepEqual(updated?.notifyChannels, ['telegram']);
  });
});
