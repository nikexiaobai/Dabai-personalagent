import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { test, type TestContext } from 'node:test';
import type { AppConfig } from '../src/config/env.js';
import { ModelError, streamCompletion } from '../src/llm/client.js';
import type { ChatMessage, ToolSpec } from '../src/types/index.js';

async function model(t: TestContext, handler: RequestListener): Promise<AppConfig> {
  const server = createServer(handler).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    llmBaseUrl: `http://127.0.0.1:${address.port}/v1`,
    llmApiKey: 'test-token',
    llmModel: 'local-test',
    port: 0, repoRoot: '', dataDir: '', sessionsDir: '', tracesDir: '', memoryFile: '',
    skillsDir: '', workspaceDir: '', confirmTimeoutMs: 1000,
  };
}

const frame = (delta: unknown, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\r\n\r\n`;
const complete = (config: AppConfig, signal = new AbortController().signal) =>
  streamCompletion(config, [], [], async () => {}, signal);

test('converts tool history and streams split UTF-8 and CRLF events before EOF', async (t) => {
  const spec: ToolSpec = { name: 'read_file', description: 'read', parameters: { type: 'object' }, tier: 'auto' };
  const history: ChatMessage[] = [
    { role: 'system', content: 'prompt', id: 's', createdAt: '' },
    { role: 'user', content: 'read', id: 'u', createdAt: '' },
    { role: 'assistant', content: '', id: 'a', createdAt: '',
      toolCalls: [{ id: 'call1', name: spec.name, arguments: '{}' }] },
    { role: 'tool', content: 'ok', toolCallId: 'call1', name: spec.name, id: 't', createdAt: '' },
  ];
  const config = await model(t, async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer test-token');
    let raw = '';
    for await (const part of req) raw += part;
    assert.deepEqual(JSON.parse(raw), {
      model: 'local-test', stream: true,
      messages: [
        { role: 'system', content: 'prompt' }, { role: 'user', content: 'read' },
        { role: 'assistant', content: null, tool_calls: [
          { type: 'function', id: 'call1', function: { name: spec.name, arguments: '{}' } },
        ] },
        { role: 'tool', tool_call_id: 'call1', content: 'ok' },
      ],
      tools: [{ type: 'function', function: {
        name: spec.name, description: spec.description, parameters: spec.parameters,
      } }],
    });
    const bytes = Buffer.from(': ping\n\n' + frame({ content: '你' }));
    const split = bytes.indexOf('你') + 1;
    res.write(bytes.subarray(0, split));
    setTimeout(() => res.write(bytes.subarray(split, -1)), 5);
    setTimeout(() => res.write('\n' + frame({ content: '好' }) + 'data: [DONE]\n\n'), 10);
    // Leave the connection open. [DONE] must finish the client without EOF.
  });
  const deltas: string[] = [];
  const reply = await streamCompletion(config, history, [spec], async (text) => {
    deltas.push(text);
  }, AbortSignal.timeout(3000));
  assert.deepEqual(deltas, ['你', '好']);
  assert.deepEqual(reply, { content: '你好', toolCalls: [] });
});

test('merges interleaved tool fragments by index and accepts a terminal finish_reason', async (t) => {
  const config = await model(t, (_, res) => res.end(
    frame({ content: null, tool_calls: [
      { index: 1, id: 'b', function: { name: 'web_fetch', arguments: '{"url":' } },
      { index: 0, id: 'a', function: { name: 'read_', arguments: '{"path":' } },
    ] }) +
    frame({ tool_calls: [
      { index: 0, function: { name: 'file', arguments: '"notes.md"}' } },
      { index: 1, function: { arguments: '"https://example.org"}' } },
    ] }, 'tool_calls') + 'data: {"choices":[],"usage":{}}\n\n'
  ));
  assert.deepEqual(await complete(config), { content: '', toolCalls: [
    { id: 'a', name: 'read_file', arguments: '{"path":"notes.md"}' },
    { id: 'b', name: 'web_fetch', arguments: '{"url":"https://example.org"}' },
  ] });
});

test('rejects missing configuration and incomplete, invalid or failed streams without exposing raw errors', async (t) => {
  const responses: [number, string][] = [
    [401, 'test-token'],
    [200, 'data: {"error":{"message":"test-token"}}\n\n'],
    [200, 'event: error\ndata: test-token\n\n'],
    [200, 'data: test-token\n\n'],
    [200, frame({ content: 'partial' })],
    [200, frame({ content: 'partial' }, 'length') + 'data: [DONE]\n\n'],
    [200, frame({ tool_calls: [{ index: 0, function: { name: 'x' } }] }, 'tool_calls')],
    [200, 'data: [DONE]\n\n'],
  ];
  let count = 0;
  const config = await model(t, (_, res) => {
    const [status, text] = responses[count++]!;
    res.writeHead(status).end(text);
  });
  await assert.rejects(complete({ ...config, llmApiKey: '' }), /LLM_API_KEY/);
  assert.equal(count, 0);
  for (const _ of responses) {
    await assert.rejects(complete(config), (err) =>
      err instanceof ModelError && !err.message.includes(config.llmApiKey));
  }
});

test('cancels a running stream when the client disconnects', async (t) => {
  const controller = new AbortController();
  const config = await model(t, (_, res) => res.write(frame({ content: 'hello' })));
  await assert.rejects(streamCompletion(config, [], [], async () => {
    controller.abort();
  }, controller.signal), { name: 'AbortError' });
});

test('stops before forwarding an echoed credential or executing a tool that contains it', async (t) => {
  const responses = [
    frame({ content: 'test-' }) + frame({ content: 'token' }, 'stop'),
    frame({ tool_calls: [
      { index: 0, id: 'a', function: { name: 'read_file', arguments: '{"path":"test-token"}' } },
    ] }, 'tool_calls'),
    frame({ content: 'my test-' }) + frame({ content: 'case test' }, 'stop'),
  ];
  const config = await model(t, (_, res) => res.end(responses.shift()));
  let output = '';
  await assert.rejects(streamCompletion(config, [], [], async (text) => {
    output += text;
  }, new AbortController().signal), /敏感信息/);
  assert.equal(output, '');
  await assert.rejects(complete(config), /敏感信息/);
  const reply = await streamCompletion(config, [], [], async (text) => {
    output += text;
  }, new AbortController().signal);
  assert.equal(output, 'my test-case test');
  assert.equal(reply.content, output);
});

test('converts a timed-out request to a safe error', async (t) => {
  const config = await model(t, (_, res) => res.flushHeaders());
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const pending = complete(config);
  timeout.abort();
  await assert.rejects(pending, (err) => err instanceof ModelError && err.message.includes('超时'));
});
