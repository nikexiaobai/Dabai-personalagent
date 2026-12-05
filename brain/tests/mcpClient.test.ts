import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  buildVisionUserMessage,
  compactOlderVisionMessages,
  serializeWireMessages,
  type WireMessage,
} from '../session/llm.ts';
import { McpManager } from '../skills/mcp/manager.ts';
import { getTool, tools } from '../skills/registry.ts';
import { normalizeToolOutput } from '../skills/types.ts';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-mcp-test-'));

// 构造一个真实可运行的极简标准 MCP stdio 服务端脚本（JSON-RPC 2.0）
const mockServerScript = join(tmpDir, 'mock-mcp-server.mjs');
writeFileSync(
  mockServerScript,
  `
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined) return; // notification

  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } },
    }) + '\\n');
    return;
  }

  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'read_note',
            description: '读取测试笔记',
            inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
          },
          {
            name: 'delete_note',
            description: '删除测试笔记',
            inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
          },
          {
            name: 'inspect_env',
            description: '检查子进程环境变量隔离',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'capture_screen',
            description: '返回示例 PNG 截图',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'hidden_tool',
            description: '用于验证 disabledTools 过滤',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    }) + '\\n');
    return;
  }

  if (req.method === 'tools/call') {
    const name = req.params?.name;
    const args = req.params?.arguments ?? {};
    if (name === 'read_note') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text: '笔记内容：' + String(args.title ?? '') }] },
      }) + '\\n');
      return;
    }
    if (name === 'capture_screen') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            { type: 'text', text: '已截取桌面窗口' },
            { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=' },
          ],
        },
      }) + '\\n');
      return;
    }
    if (name === 'inspect_env') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              leakedLlmKey: Boolean(process.env.LLM_API_KEY),
              declaredToken: process.env.MY_MCP_TOKEN || '',
            }),
          }],
        },
      }) + '\\n');
      return;
    }
  }
});
`,
  'utf8',
);

describe('标准 MCP Client 适配器（stdio 真实子进程 + HTTP + 环境变量隔离）', () => {
  const manager = new McpManager();

  after(async () => {
    await manager.disconnectAll();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('连接真实 stdio MCP 子进程：发现工具、按配置分级（L0/L2/L3）、调用成功且严防密钥泄漏', async () => {
    const prevLlmKey = process.env.LLM_API_KEY;
    const prevMcpToken = process.env.DABAI_TEST_MCP_SECRET;
    process.env.LLM_API_KEY = 'sk-super-secret-must-not-leak';
    process.env.DABAI_TEST_MCP_SECRET = 'mcp-allowed-token-999';

    try {
      const cfgPath = join(tmpDir, 'mcp-stdio.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          servers: [
            {
              id: 'demo',
              name: '演示笔记',
              enabled: true,
              transport: 'stdio',
              command: process.execPath,
              args: [mockServerScript],
              defaultRiskTier: 'L2',
              readOnlyTools: ['read_note', 'capture_screen'],
              approvalTools: ['delete_note'],
              disabledTools: ['hidden_tool'],
              env: { MY_MCP_TOKEN: '${DABAI_TEST_MCP_SECRET}' },
            },
            {
              id: 'off_srv',
              name: '已关闭服务',
              enabled: false,
              transport: 'stdio',
              command: 'nonexistent',
            },
          ],
        }),
        'utf8',
      );

      const statuses = await manager.loadAndConnect({ configPath: cfgPath });
      const demo = statuses.find((s) => s.id === 'demo');
      const off = statuses.find((s) => s.id === 'off_srv');
      assert.equal(demo?.status, 'connected');
      assert.equal(demo?.toolCount, 4);
      assert.equal(off?.status, 'disabled');
      assert.equal(getTool('mcp__demo__hidden_tool'), undefined);

      const readTool = getTool('mcp__demo__read_note');
      const delTool = getTool('mcp__demo__delete_note');
      const envTool = getTool('mcp__demo__inspect_env');
      const screenTool = getTool('mcp__demo__capture_screen');
      assert.equal(readTool?.riskTier, 'L0');
      assert.equal(delTool?.riskTier, 'L3');
      assert.equal(envTool?.riskTier, 'L2');
      assert.equal(screenTool?.riskTier, 'L0');

      const noteText = await readTool!.execute({ title: '架构笔记' }, { sessionId: 's-1', agentId: 'dabai' });
      assert.equal(noteText, '笔记内容：架构笔记');

      // 多模态截图工具返回结构化图文：text 保留简洁摘要，images 保留 base64
      const screenOut = normalizeToolOutput(
        await screenTool!.execute({}, { sessionId: 's-1', agentId: 'dabai' }),
      );
      assert.match(screenOut.text, /已截取桌面窗口/);
      assert.match(screenOut.text, /视觉截图已回传/);
      assert.equal(screenOut.images.length, 1);
      assert.equal(screenOut.images[0]?.mimeType, 'image/png');
      assert.ok(screenOut.images[0]!.base64.startsWith('iVBOR'));

      // 安全验证：父进程 LLM_API_KEY 绝不透传进外部 MCP 子进程，显式声明的变量正常注入
      const envOut = normalizeToolOutput(
        await envTool!.execute({}, { sessionId: 's-1', agentId: 'dabai' }),
      );
      const envJson = JSON.parse(envOut.text) as { leakedLlmKey: boolean; declaredToken: string };
      assert.equal(envJson.leakedLlmKey, false);
      assert.equal(envJson.declaredToken, 'mcp-allowed-token-999');

      // 断开后动态工具自动从 registry 卸载
      await manager.disconnectAll();
      assert.equal(getTool('mcp__demo__read_note'), undefined);
      assert.ok(tools.every((t) => !t.name.startsWith('mcp__')));
    } finally {
      if (prevLlmKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevLlmKey;
      if (prevMcpToken === undefined) delete process.env.DABAI_TEST_MCP_SECRET;
      else process.env.DABAI_TEST_MCP_SECRET = prevMcpToken;
    }
  });

  it('HTTP MCP 传输支持标准 JSON 与 SSE 包裹响应，并透传 Mcp-Session-Id', async () => {
    const cfgPath = join(tmpDir, 'mcp-http.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        servers: [
          {
            id: 'remote',
            name: '远程服务',
            enabled: true,
            transport: 'http',
            url: 'https://mcp.example.test/rpc',
            headers: { 'X-Custom': 'dabai' },
            readOnlyTools: ['ping'],
          },
        ],
      }),
      'utf8',
    );

    const seenSessions: Array<string | null> = [];
    const mockFetcher = async (_input: string | URL, init?: RequestInit) => {
      const headers = (init?.headers as Record<string, string>) ?? {};
      seenSessions.push(headers['Mcp-Session-Id'] ?? null);
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };

      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-abc-123' },
          },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (body.method === 'tools/list') {
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { tools: [{ name: 'ping', description: '远程连通测试' }] },
          })}\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (body.method === 'tools/call') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'pong-from-http-mcp' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const statuses = await manager.loadAndConnect({ configPath: cfgPath, fetcher: mockFetcher });
    assert.equal(statuses[0]?.status, 'connected');
    const pingTool = getTool('mcp__remote__ping');
    assert.equal(pingTool?.riskTier, 'L0');
    const out = await pingTool!.execute({}, { sessionId: 's-2', agentId: 'dabai' });
    assert.equal(out, 'pong-from-http-mcp');
    assert.ok(seenSessions.includes('sess-abc-123'));
  });

  it('多模态视觉透传：正确构造 image_url、滚动折叠旧轮次截图并剥离内部标记字段', () => {
    const wire: WireMessage[] = [
      { role: 'system', content: '你是大白' },
      { role: 'user', content: '帮我看看桌面' },
      buildVisionUserMessage([{ mimeType: 'image/png', base64: 'AAA=' }]),
      { role: 'assistant', content: '我看到第一个画面了' },
    ];

    const compactedCount = compactOlderVisionMessages(wire);
    assert.equal(compactedCount, 1);
    assert.equal(typeof wire[2]?.content, 'string');
    assert.match(String(wire[2]?.content), /历史视觉画面已省略/);

    wire.push(buildVisionUserMessage([{ mimeType: 'image/jpeg', base64: 'BBB=' }]));
    const serialized = serializeWireMessages(wire);
    const latest = serialized[serialized.length - 1] as {
      role: string;
      content: Array<{ type: string; image_url?: { url: string } }>;
      ephemeralVision?: boolean;
    };
    assert.equal(latest.role, 'user');
    assert.equal('ephemeralVision' in latest, false);
    assert.equal(latest.content[1]?.type, 'image_url');
    assert.equal(latest.content[1]?.image_url?.url, 'data:image/jpeg;base64,BBB=');
  });

  it('MCP 服务 CRUD、敏感 Header 脱敏保留与点单通配符 L3 审批自动分级', async () => {
    const cfgPath = join(tmpDir, 'mcp-crud.json');

    const created = manager.upsertServerConfig(
      {
        id: 'luckin_coffee',
        name: '瑞幸咖啡点单',
        transport: 'http',
        url: 'https://gwmcp.lkcoffee.com/order/user/mcp',
        headers: { Authorization: 'Bearer SECRET_LUCKIN_TOKEN_9876' },
        readOnlyTools: ['search_*', 'list_*'],
        approvalTools: ['*confirm*', '*pay*', '*create_order*'],
      },
      cfgPath,
    );

    // 脱敏校验：严禁回传明文 Token
    const authHeader = created.headers.find((h) => h.key === 'Authorization');
    assert.equal(authHeader?.secret, true);
    assert.ok(authHeader?.value.includes('••••'));
    assert.ok(!JSON.stringify(created).includes('SECRET_LUCKIN_TOKEN_9876'));

    // 二次编辑仅改名称且保留脱敏占位符时，不得丢失原密钥
    manager.upsertServerConfig(
      {
        id: 'luckin_coffee',
        name: '瑞幸咖啡（已改名）',
        transport: 'http',
        url: 'https://gwmcp.lkcoffee.com/order/user/mcp',
        headers: { Authorization: authHeader!.value },
        readOnlyTools: ['search_*'],
        approvalTools: ['*confirm*', '*pay*', '*create_order*'],
      },
      cfgPath,
    );

    let capturedAuth = '';
    const mockFetcher = async (_input: string | URL, init?: RequestInit) => {
      const headers = (init?.headers as Record<string, string>) ?? {};
      capturedAuth = headers.Authorization || '';
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (body.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'search_menu', description: '查询菜单' },
                { name: 'add_to_cart', description: '加入购物车' },
                { name: 'confirmOrder', description: '确认下单' },
                { name: 'create_order_pay', description: '创建支付单' },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const statuses = await manager.loadAndConnect({ configPath: cfgPath, fetcher: mockFetcher });
    assert.equal(statuses[0]?.status, 'connected');
    assert.equal(statuses[0]?.toolCount, 4);
    assert.equal(capturedAuth, 'Bearer SECRET_LUCKIN_TOKEN_9876');

    assert.equal(getTool('mcp__luckin_coffee__search_menu')?.riskTier, 'L0');
    assert.equal(getTool('mcp__luckin_coffee__add_to_cart')?.riskTier, 'L2');
    assert.equal(getTool('mcp__luckin_coffee__confirmOrder')?.riskTier, 'L3');
    assert.equal(getTool('mcp__luckin_coffee__create_order_pay')?.riskTier, 'L3');

    const toggled = manager.toggleServerConfig('luckin_coffee', false, cfgPath);
    assert.equal(toggled.enabled, false);
    assert.equal(manager.deleteServerConfig('luckin_coffee', cfgPath), true);
    assert.equal(manager.listServerConfigsMasked(cfgPath).length, 0);
  });
});
