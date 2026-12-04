import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { McpManager } from '../skills/mcp/manager.ts';
import { getTool, tools } from '../skills/registry.ts';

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
              readOnlyTools: ['read_note'],
              approvalTools: ['delete_note'],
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
      assert.equal(demo?.toolCount, 3);
      assert.equal(off?.status, 'disabled');

      const readTool = getTool('mcp__demo__read_note');
      const delTool = getTool('mcp__demo__delete_note');
      const envTool = getTool('mcp__demo__inspect_env');
      assert.equal(readTool?.riskTier, 'L0');
      assert.equal(delTool?.riskTier, 'L3');
      assert.equal(envTool?.riskTier, 'L2');

      const noteText = await readTool!.execute({ title: '架构笔记' }, { sessionId: 's-1', agentId: 'dabai' });
      assert.equal(noteText, '笔记内容：架构笔记');

      // 安全验证：父进程 LLM_API_KEY 绝不透传进外部 MCP 子进程，显式声明的变量正常注入
      const envJson = JSON.parse(
        await envTool!.execute({}, { sessionId: 's-1', agentId: 'dabai' }),
      ) as { leakedLlmKey: boolean; declaredToken: string };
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
});
