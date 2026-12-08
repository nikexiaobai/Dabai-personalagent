import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-http-loop-test-'));
const prevEnv = {
  DABAI_DB_PATH: process.env.DABAI_DB_PATH,
  DABAI_MEMORY_DIR: process.env.DABAI_MEMORY_DIR,
  DABAI_LLM_SETTINGS_PATH: process.env.DABAI_LLM_SETTINGS_PATH,
  DABAI_WECHAT_STATE_PATH: process.env.DABAI_WECHAT_STATE_PATH,
  DABAI_MCP_CONFIG_PATH: process.env.DABAI_MCP_CONFIG_PATH,
  OWNER_TOKEN: process.env.OWNER_TOKEN,
  LLM_API_KEY: process.env.LLM_API_KEY,
  LLM_BASE_URL: process.env.LLM_BASE_URL,
  LLM_MODEL: process.env.LLM_MODEL,
};

process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');
process.env.DABAI_MEMORY_DIR = join(tmpDir, 'memory');
process.env.DABAI_LLM_SETTINGS_PATH = join(tmpDir, 'llm.settings.json');
process.env.DABAI_WECHAT_STATE_PATH = join(tmpDir, 'wechat.session.json');
process.env.DABAI_MCP_CONFIG_PATH = join(tmpDir, 'mcp.config.json');
process.env.LLM_API_KEY = '';

const { createApp } = await import('../app.ts');
const { sessionRuntime } = await import('../session/runtime.ts');
const {
  buildVisionUserMessage,
  burnEphemeralVisionMessages,
  parseToolCallArgs,
  streamLLM,
} = await import('../llm/client.ts');
const { formatApprovalSummary } = await import('../vault/approval.ts');
const { resolveVaultTemplate } = await import('../vault/secrets.ts');
const {
  handleWechatInbound,
  isWechatUrgentControlCommand,
} = await import('../channels/wechat/inboundHandler.ts');

sessionRuntime.start();

function createSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('HTTP 鉴权/跨站防护、流式 LLM 协议边界与微信远程控制安全', () => {
  after(async () => {
    await sessionRuntime.shutdown();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('启用 OWNER_TOKEN 时：未授权 /api/health 严格脱敏，Bearer 与 ?token= 恒定时间鉴权生效', async () => {
    process.env.OWNER_TOKEN = 'super-secret-owner-token';
    const app = createApp();

    // 1. 未携带 token 访问 /api/health：仅返回存活与 authRequired=true，绝不泄漏 wechat/tools/mcpServers
    const anonHealthRes = await app.request('/api/health');
    assert.equal(anonHealthRes.status, 200);
    const anonHealth = (await anonHealthRes.json()) as Record<string, unknown>;
    assert.equal(anonHealth.ok, true);
    assert.equal(anonHealth.authRequired, true);
    assert.deepEqual(anonHealth.tools, []);
    assert.equal(anonHealth.wechat, undefined);
    assert.equal(anonHealth.mcpServers, undefined);

    // 2. 未携带或错误 token 访问业务接口 -> 401
    const unauthSessions = await app.request('/api/sessions');
    assert.equal(unauthSessions.status, 401);
    const wrongToken = await app.request('/api/sessions', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrongToken.status, 401);

    // 3. 正确 Bearer Token -> 200，且 /api/health 返回完整工具清单
    const okSessions = await app.request('/api/sessions', {
      headers: { Authorization: 'Bearer super-secret-owner-token' },
    });
    assert.equal(okSessions.status, 200);

    const authedHealthRes = await app.request('/api/health?token=super-secret-owner-token');
    assert.equal(authedHealthRes.status, 200);
    const authedHealth = (await authedHealthRes.json()) as { tools: unknown[] };
    assert.ok(authedHealth.tools.length > 0);
  });

  it('未启用 OWNER_TOKEN 时：阻断外部恶意网页 Origin 跨站请求，放行本机与移动端请求，不存在会话返回 404', async () => {
    process.env.OWNER_TOKEN = '';
    const app = createApp();

    // 外部恶意网站跨站请求 -> 403 拦截（防止浏览器 Drive-by RCE 修改 MCP 配置或跨站读取）
    const csrfRes = await app.request('/api/mcp/reload', {
      method: 'POST',
      headers: { Origin: 'https://evil.attacker.example' },
    });
    assert.equal(csrfRes.status, 403);

    const crossSiteGetRes = await app.request('/api/sessions', {
      headers: { Origin: 'https://evil.attacker.example' },
    });
    assert.equal(crossSiteGetRes.status, 403);

    // 本机前端 Origin 正常放行
    const localRes = await app.request('/api/sessions', {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.equal(localRes.status, 200);

    // 移动端无 Origin 头正常放行，且向不存在的会话发消息返回 404 而非 500
    const missingPromptRes = await app.request('/api/sessions/s-non-existent/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '你好' }),
    });
    assert.equal(missingPromptRes.status, 404);
    const missingBody = (await missingPromptRes.json()) as { error?: string };
    assert.match(missingBody.error || '', /会话不存在/);
  });

  it('streamLLM：空工具数组省略 tools 字段、兼容无尾换行 [DONE]、拦截截断参数 JSON', async () => {
    process.env.LLM_API_KEY = 'sk-unit-test-key';
    let capturedBody: Record<string, unknown> | null = null;
    const deltas: string[] = [];

    const out = await streamLLM({
      messages: [{ role: 'user', content: '总结一下' }],
      tools: [],
      sessionId: 's-llm-test',
      signal: new AbortController().signal,
      onDelta: (t) => deltas.push(t),
      fetcher: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"你好，"}}]}\n\n',
          // 刻意拆分跨 chunk 且最后一行无换行符 \n
          'data: {"choices":[{"delta":{"content":"已完成总结"},"finish_reason":null}]}\n',
          'data: [DONE]',
        ]);
      },
    });

    assert.ok(capturedBody);
    assert.equal('tools' in capturedBody!, false);
    assert.equal(out.content, '你好，已完成总结');
    assert.equal(deltas.join(''), '你好，已完成总结');

    // 验证截断/非法 tool_calls arguments 会标记 parseError，绝不静默当成 {}
    const badArgs = parseToolCallArgs('{"path":"docs/SPEC.md"');
    assert.ok(badArgs.parseError);
    assert.deepEqual(badArgs.args, {});

    const arrayArgs = parseToolCallArgs('[1, 2, 3]');
    assert.ok(arrayArgs.parseError);

    process.env.LLM_API_KEY = '';
  });

  it('视觉截图用后即焚保留 L3 审批回执文本，且审批摘要与 Vault 模板严格防泄密', () => {
    const receipt = '[系统回执] 你发起的 L3 高危工具 mcp__pay__checkout 已获用户批准并执行完毕，结果：订单号 #8899';
    const wire = [
      buildVisionUserMessage([{ mimeType: 'image/png', base64: 'AAAA' }], receipt),
    ];
    const burned = burnEphemeralVisionMessages(wire);
    assert.equal(burned, 1);
    assert.equal(typeof wire[0].content, 'string');
    assert.match(String(wire[0].content), /订单号 #8899/);
    assert.match(String(wire[0].content), /用后即焚/);

    // L3 审批摘要展示关键参数并自动脱敏敏感字段
    const summary = formatApprovalSummary('mcp__github__merge_pull_request', {
      repo: 'dabai/agent',
      pullNumber: 42,
      accessToken: 'ghp_super_secret_123',
    });
    assert.match(summary, /repo=dabai\/agent/);
    assert.match(summary, /pullNumber=42/);
    assert.match(summary, /accessToken=\[已脱敏\]/);
    assert.doesNotMatch(summary, /ghp_super_secret_123/);

    // Vault 模板拒绝外泄 Brain 核心主密钥，但正常解析普通外部变量
    process.env.OWNER_TOKEN = 'owner-top-secret';
    process.env.LLM_API_KEY = 'sk-top-secret';
    process.env.CUSTOM_EXT_TOKEN = 'ext-allowed-123';
    assert.equal(resolveVaultTemplate('Bearer ${OWNER_TOKEN}${LLM_API_KEY}'), 'Bearer ');
    assert.equal(resolveVaultTemplate('Bearer ${CUSTOM_EXT_TOKEN}'), 'Bearer ext-allowed-123');
    assert.equal(resolveVaultTemplate('Bearer ${ENV:CUSTOM_EXT_TOKEN}'), 'Bearer ext-allowed-123');
    delete process.env.CUSTOM_EXT_TOKEN;
    process.env.OWNER_TOKEN = '';
    process.env.LLM_API_KEY = '';
  });

  it('微信入站安全：/stop 识别为紧急旁路控制指令，闲聊 "ok" 不会误批准其他端 L3 审批单', async () => {
    assert.equal(isWechatUrgentControlCommand('/stop'), true);
    assert.equal(isWechatUrgentControlCommand('  停止 '), true);
    assert.equal(isWechatUrgentControlCommand('帮我查天气'), false);

    // 在网页会话挂起一张 L3 审批单
    const webSession = sessionRuntime.create('网页端会话');
    const resolvedIds: string[] = [];
    const replies: string[] = [];
    const persisted = {
      botToken: 'wx-bot-token',
      botId: 'bot-1',
      baseUrl: 'https://ilinkai.weixin.qq.com',
      ownerUserId: 'wx_owner_01',
      sessionId: sessionRuntime.create('微信 · 大白').id,
    };

    const fakeApproval = {
      id: 'apr-web12345',
      sessionId: webSession.id,
      agentId: 'dabai',
      messageId: 'm-1',
      toolCallId: 'tc-1',
      toolName: 'write_workspace_file',
      riskTier: 'L3' as const,
      args: { path: 'a.txt', content: 'hi' },
      argsHash: 'hash',
      summary: '覆写工作区文件 a.txt',
      status: 'pending' as const,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    let promptCalledWith = '';
    const mockDeps = {
      fetcher: fetch,
      getPersisted: () => persisted,
      broadcastStatus: () => {},
      outbound: {
        withTyping: async (_u: string, _c: string | undefined, fn: () => Promise<void>) => fn(),
        sendReply: async (_u: string, text: string) => {
          replies.push(text);
        },
      } as never,
      session: {
        create: (t?: string) => sessionRuntime.create(t),
        subscribe: (_id: string, fn: (ev: { type: 'session'; session: never }) => void) => {
          setTimeout(() => {
            fn({
              type: 'session',
              session: {
                id: persisted.sessionId,
                agentId: 'dabai',
                title: '微信 · 大白',
                status: 'completed',
                fencingToken: 1,
                updatedAt: new Date().toISOString(),
                queue: [],
                messages: [{ id: 'm-reply', role: 'assistant', content: '正常收到 ok' }],
              } as never,
            });
          }, 5);
          return () => {};
        },
        abort: () => true,
        listPendingApprovals: () => [fakeApproval],
        resolveApproval: async (id: string) => {
          resolvedIds.push(id);
          return { approval: fakeApproval, resumed: true };
        },
        prompt: async (_sid: string, text: string) => {
          promptCalledWith = text;
        },
        emitGlobalEvent: () => {},
      },
    };

    // 微信发送日常口语 "ok" -> 绝不能误触发网页端 webSession 的 L3 审批放行！
    await handleWechatInbound(
      { messageId: '1001', fromUserId: 'wx_owner_01', text: 'ok', images: [], fileNames: [] },
      mockDeps,
    );
    assert.equal(resolvedIds.length, 0);
    assert.equal(promptCalledWith, 'ok');

    // 微信显式发送 "批准 apr-web12345" -> 允许精准远程批准跨端审批单
    await handleWechatInbound(
      { messageId: '1002', fromUserId: 'wx_owner_01', text: '批准 apr-web12345', images: [], fileNames: [] },
      mockDeps,
    );
    assert.deepEqual(resolvedIds, ['apr-web12345']);
  });
});
