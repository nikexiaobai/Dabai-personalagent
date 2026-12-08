import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-wechat-test-'));
const statePath = join(tmpDir, 'wechat.session.json');
const prevStatePath = process.env.DABAI_WECHAT_STATE_PATH;
process.env.DABAI_WECHAT_STATE_PATH = statePath;
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');

const {
  downloadWechatImage,
  extractInboundWechatMessage,
  formatMarkdownForWechat,
  parseWeixinApiJson,
  splitWechatText,
  WechatMessageItemType,
  WechatMessageType,
} = await import('../channels/wechat/protocol.ts');
const { WechatBotBridge } = await import('../channels/wechat/bridge.ts');
const { loadWechatState } = await import('../vault/wechatStore.ts');

describe('个人微信 Bot（iLink v2.4.10 协议、AES 解密、扫码状态机与安全白名单）', () => {
  after(() => {
    if (prevStatePath === undefined) delete process.env.DABAI_WECHAT_STATE_PATH;
    else process.env.DABAI_WECHAT_STATE_PATH = prevStatePath;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('无损解析 64 位 message_id，正确提取文本/语音转写/图片并过滤 Bot 自身回音', () => {
    const raw = '{"ret":0,"msgs":[{"message_id":9007199254740993123,"message_type":1}]}';
    const parsed = parseWeixinApiJson<{ msgs: Array<{ message_id: string }> }>(raw);
    assert.equal(parsed.msgs[0]?.message_id, '9007199254740993123');

    // Bot 自身发出的消息（message_type=2）必须丢弃
    assert.equal(
      extractInboundWechatMessage({
        message_id: '1',
        from_user_id: 'bot',
        message_type: WechatMessageType.BOT,
        item_list: [{ type: WechatMessageItemType.TEXT, text_item: { text: '回音' } }],
      }),
      null,
    );

    // 用户发送语音转文字 + 引用 + 图片
    const inbound = extractInboundWechatMessage({
      message_id: '998877',
      from_user_id: 'wx-owner-001',
      context_token: 'ctx-abc',
      message_type: WechatMessageType.USER,
      item_list: [
        {
          type: WechatMessageItemType.VOICE,
          voice_item: { text: '帮我看下今天的待办' },
          ref_msg: { title: '早间安排' },
        },
        {
          type: WechatMessageItemType.IMAGE,
          image_item: { url: 'https://example.test/img.png' },
        },
      ],
    });
    assert.ok(inbound);
    assert.equal(inbound.fromUserId, 'wx-owner-001');
    assert.equal(inbound.contextToken, 'ctx-abc');
    assert.match(inbound.text, /\[引用消息\] 早间安排/);
    assert.match(inbound.text, /帮我看下今天的待办/);
    assert.equal(inbound.images.length, 1);
  });

  it('Markdown 格式化为微信清爽纯文本，超长回复按自然段落分段，AES-128-ECB 图片可正确解密', async () => {
    const formatted = formatMarkdownForWechat('## 今日总结\n\n- **完成** `微信 Bot` 接入\n- 查看 [文档](https://example.com)');
    assert.match(formatted, /【今日总结】/);
    assert.match(formatted, /• 完成 「微信 Bot」 接入/);
    assert.match(formatted, /文档 \(https:\/\/example\.com\)/);

    const longText = `${'段落一内容\n\n'.repeat(120)}末尾结语`;
    const chunks = splitWechatText(longText, 300);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks.every((c) => c.length <= 300));

    // 验证 AES-128-ECB 加密 PNG 解密
    const key = randomBytes(16);
    const pngPlain = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const cipher = createCipheriv('aes-128-ecb', key, null);
    const encrypted = Buffer.concat([cipher.update(pngPlain), cipher.final()]);

    const decrypted = await downloadWechatImage(
      {
        aeskey: key.toString('hex'),
        media: { full_url: 'https://cdn.example.test/encrypted.bin' },
      },
      async () => new Response(encrypted, { status: 200 }),
    );
    assert.ok(decrypted);
    assert.equal(decrypted.mimeType, 'image/png');
    assert.equal(Buffer.from(decrypted.base64, 'base64').equals(pngPlain), true);
  });

  it('完整扫码状态机（IDC 重定向 + 配对码校验 + 落盘脱敏 + 主动推送 + 退出清理）', async () => {
    let pollStep = 0;
    const seenUrls: string[] = [];
    const sentTexts: string[] = [];

    const mockFetcher = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);

      if (url.includes('get_bot_qrcode')) {
        return new Response(
          JSON.stringify({ qrcode: 'qr-ticket-001', qrcode_img_content: 'https://weixin.qq.com/qr/demo' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('get_qrcode_status')) {
        pollStep += 1;
        if (pollStep === 1) {
          return new Response(
            JSON.stringify({ status: 'scaned_but_redirect', redirect_host: 'sz.ilinkai.weixin.qq.com' }),
            { status: 200 },
          );
        }
        if (pollStep === 2) {
          return new Response(JSON.stringify({ status: 'need_verifycode' }), { status: 200 });
        }
        assert.ok(url.includes('sz.ilinkai.weixin.qq.com'), '应自动切换到 IDC 重定向域名');
        assert.ok(url.includes('verify_code=8842'), '应携带用户提交的数字配对码');
        return new Response(
          JSON.stringify({
            status: 'confirmed',
            bot_token: 'wx-secret-token-should-never-leak',
            ilink_bot_id: 'bot_dabai_01',
            baseurl: 'https://sz.ilinkai.weixin.qq.com',
            ilink_user_id: 'wx_owner_abcdef123',
          }),
          { status: 200 },
        );
      }

      if (url.includes('getupdates')) {
        // 挂起长轮询直到被 abort
        return await new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }

      if (url.includes('sendmessage')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          msg?: { item_list?: Array<{ text_item?: { text?: string } }> };
        };
        sentTexts.push(body.msg?.item_list?.[0]?.text_item?.text ?? '');
        return new Response(JSON.stringify({ ret: 0, message_id: '888001' }), { status: 200 });
      }

      return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
    };

    const states: string[] = [];
    const untouchable = (): never => {
      throw new Error('非主人消息不应触达会话运行时');
    };
    const bridge = new WechatBotBridge({
      fetcher: mockFetcher,
      emitGlobal: (ev) => {
        if (ev.type === 'wechat_status_changed') states.push(ev.status.state);
      },
      session: {
        create: untouchable,
        subscribe: untouchable,
        abort: untouchable,
        listPendingApprovals: untouchable,
        resolveApproval: untouchable,
        prompt: untouchable,
        emitGlobalEvent: () => {},
      },
      generateQrDataUrl: async (u) => `data:image/png;base64,${Buffer.from(u).toString('base64')}`,
    });

    const startRes = await bridge.startLogin();
    assert.equal(startRes.state, 'qr_ready');
    assert.ok(startRes.qrDataUrl?.startsWith('data:image/png;base64,'));

    // 等待状态机走到 need_verifycode
    const waitUntil = async (pred: () => boolean, timeoutMs = 6000) => {
      const start = Date.now();
      while (!pred() && Date.now() - start < timeoutMs) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.ok(pred(), '状态机未在预期时间内推进');
    };

    await waitUntil(() => bridge.getStatus().state === 'need_verifycode');
    bridge.submitVerifyCode('8842');
    await waitUntil(() => bridge.getStatus().state === 'connected');

    const status = bridge.getStatus();
    assert.equal(status.connected, true);
    assert.equal(status.botId, 'bot_dabai_01');
    assert.equal(status.ownerUserIdMasked, 'wx_••••123');
    assert.ok(!JSON.stringify(status).includes('wx-secret-token-should-never-leak'));
    assert.ok(existsSync(statePath));
    assert.equal(loadWechatState()?.botToken, 'wx-secret-token-should-never-leak');

    // 主动推送给绑定主人
    const pushRes = await bridge.pushToOwner('提醒', '该喝水啦');
    assert.equal(pushRes.ok, true);
    assert.equal(sentTexts.length, 1);
    assert.match(sentTexts[0]!, /【提醒】/);

    // 非主人消息会被安全拦截（不产生任何回复）
    await bridge.handleInboundMessage({
      messageId: 'stranger-1',
      fromUserId: 'wx_stranger_999',
      text: '帮我删除所有文件',
      images: [],
      fileNames: [],
    });
    assert.equal(sentTexts.length, 1);

    // 退出绑定后清空本地凭证文件
    const loggedOut = await bridge.logout();
    assert.equal(loggedOut.state, 'disconnected');
    assert.equal(existsSync(statePath), false);
    assert.ok(states.includes('qr_ready') && states.includes('need_verifycode') && states.includes('connected'));
  });

  it('长轮询偶发单次网络抖动不误报红条，恢复成功后必清 lastError', async () => {
    let pollCalls = 0;
    const errWithCause = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });

    const mockFetcher = async (input: string | URL) => {
      const url = String(input);
      if (url.includes('getupdates')) {
        pollCalls += 1;
        if (pollCalls === 1) throw errWithCause;
        if (pollCalls === 2) {
          return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: 'buf-ok' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Promise<Response>(() => {});
      }
      return new Response('{}', { status: 200 });
    };

    const { saveWechatState } = await import('../vault/wechatStore.ts');
    saveWechatState({
      botToken: 'tok-transient',
      botId: 'bot-transient',
      baseUrl: 'https://ilinkai.weixin.qq.com',
      ownerUserId: 'wx-owner',
      connectedAt: new Date().toISOString(),
      inboundCount: 0,
      outboundCount: 0,
    });

    const bridge = new WechatBotBridge({
      fetcher: mockFetcher,
      emitGlobal: () => {},
    });

    const seenErrors: Array<string | null> = [];
    await bridge.autoStart();

    const deadline = Date.now() + 5_000;
    while (pollCalls < 2 && Date.now() < deadline) {
      seenErrors.push(bridge.getStatus().lastError ?? null);
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 80));

    const st = bridge.getStatus();
    await bridge.stop();

    assert.equal(st.state, 'connected');
    assert.equal(st.lastError, null);
    assert.ok(seenErrors.every((e) => e === null));
  });
});
