import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AppConfig } from '../src/config/env.js';
import type { TraceRecord } from '../src/agent/trace.js';
import { createApp } from '../src/server/app.js';
import type { SessionSummary, SseEvent } from '../src/types/index.js';

async function listen(t: TestContext, server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}

async function fixture(t: TestContext, replies: unknown[] = [], timeout = 3000) {
  const root = await mkdtemp(path.join(tmpdir(), 'dabai-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const history: { role: string; content: string }[][] = [];
  const model = await listen(t, createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    history.push(JSON.parse(raw).messages);
    const delta = replies.shift();
    if (!delta) return res.writeHead(503).end('private diagnostics');
    const response = JSON.stringify({ choices: [{ delta }] });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + response + '\n\ndata: [DONE]\n\n');
  }));
  const config: AppConfig = {
    repoRoot: root, dataDir, workspaceDir: root, port: 0, confirmTimeoutMs: timeout,
    memoryFile: path.join(dataDir, 'MEMORY.md'), tracesDir: path.join(dataDir, 'traces'),
    sessionsDir: path.join(dataDir, 'sessions'),
    skillsDir: path.join(dataDir, 'skills'), llmBaseUrl: model + '/v1', llmModel: 'test',
    llmApiKey: replies.length ? 'private-test-key' : '',
  };
  const url = await listen(t, createServer(createApp(config)));
  const api = (endpoint: string, method = 'GET', body?: unknown, signal?: AbortSignal) =>
    fetch(url + '/api' + endpoint, {
      method, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
    });
  const newSession = async () => {
    const res = await api('/sessions', 'POST', {});
    assert.equal(res.status, 201);
    return (await res.json() as { session: SessionSummary }).session.id;
  };
  return { config, url, history, api, newSession };
}

async function readTraces(config: AppConfig): Promise<TraceRecord[]> {
  const files = (await readdir(config.tracesDir)).sort();
  const records: TraceRecord[] = [];
  for (const file of files) {
    assert.match(file, /^\d{4}-\d{2}-\d{2}\.jsonl$/);
    const raw = await readFile(path.join(config.tracesDir, file), 'utf8');
    for (const line of raw.trim().split('\n')) records.push(JSON.parse(line));
  }
  return records;
}

async function* events(res: Response): AsyncGenerator<SseEvent> {
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/event-stream/);
  let buffer = '';
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
    const parts = (buffer + chunk).split('\n\n');
    buffer = parts.pop()!;
    for (const frame of parts) {
      const match = /^event: (\w+)\ndata: (.+)$/.exec(frame);
      assert.ok(match);
      yield { type: match[1], data: JSON.parse(match[2]!) } as SseEvent;
    }
  }
  assert.equal(buffer, '');
}

function tool(name: string, args: object) {
  return { tool_calls: [{ index: 0, id: name + '-1', function: { name, arguments: JSON.stringify(args) } }] };
}

test('前端可读写记忆、管理会话。无密钥不会生成虚假回复或保存半轮消息', async (t) => {
  const { config, url, api, newSession, history } = await fixture(t);
  assert.deepEqual(await (await fetch(url + '/health')).json(), {
    ok: true, model: config.llmModel, modelConfigured: false, workspaceDir: config.workspaceDir,
  });
  assert.deepEqual(await (await api('/sessions')).json(), { sessions: [] });
  const id = await newSession();
  const content = '# MEMORY\n中文回复。\n';
  assert.deepEqual(await (await api('/memory', 'PUT', { content })).json(), { ok: true });
  assert.equal(await readFile(config.memoryFile, 'utf8'), content);
  assert.deepEqual(await (await api('/memory')).json(), { content, skills: [] });
  const res = await api('/chat', 'POST', { sessionId: id, message: '你好' });
  const frames = await Array.fromAsync(events(res));
  assert.equal(frames.length, 1);
  assert.ok(frames[0]?.type === 'error' && frames[0].data.message.includes('LLM_API_KEY'));
  const traceId = frames[0].data.traceId;
  const traces = await readTraces(config);
  assert.deepEqual(traces.map(row => row.event), ['turn_start', 'turn_end']);
  assert.ok(traces.every(row => row.traceId === traceId && row.sessionId === id));
  assert.ok(traces[1]?.event === 'turn_end' && traces[1].status === 'error');
  assert.equal(history.length, 0);
  const session = await (await api('/sessions/' + id)).json() as { messages: unknown[] };
  assert.deepEqual(session.messages, []);
  assert.deepEqual(await (await api('/sessions/' + id, 'DELETE')).json(), { ok: true });
  assert.equal((await api('/sessions/' + id)).status, 404);
  assert.equal((await api('/sessions/' + id, 'DELETE')).status, 404);
  assert.equal((await api('/chat', 'POST', { sessionId: id, message: '你好' })).status, 404);
});

test('非法参数、损坏的 JSON 和非本机网页不能读写本地数据', async (t) => {
  const { url, api } = await fixture(t);
  assert.equal((await api('/sessions', 'POST', { title: 1 })).status, 400);
  assert.equal((await api('/sessions/..%2Fbad', 'DELETE')).status, 400);
  assert.equal((await api('/sessions/%FF')).status, 400);
  assert.equal((await api('/chat', 'POST', { sessionId: 'abc', message: '  ' })).status, 400);
  assert.equal((await api('/memory', 'PUT', { content: false })).status, 400);
  assert.equal((await api('/confirm', 'POST', { id: 'unknown', approved: false })).status, 404);
  const endpoint = url + '/api/memory';
  const invalid = await fetch(endpoint, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"private":',
  });
  assert.equal(invalid.status, 400);
  assert.doesNotMatch(await invalid.text(), /private/);
  assert.equal((await fetch(endpoint, { headers: { Origin: 'https://example.org' } })).status, 403);
  const preflight = await api('/memory', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
});

test('工具审批只生效一次，同会话互斥，完成后读取完整历史并用于下一轮', async (t) => {
  const { config, api, newSession, history } = await fixture(t, [
    tool('read_file', { path: 'data/MEMORY.md' }),
    tool('write_file', { path: 'note.md', content: '已保存' }),
    { content: '成功\n🎉' }, { content: '第二轮' },
  ]);
  const sessionId = await newSession();
  const target = path.join(config.workspaceDir, 'note.md');
  await api('/memory', 'PUT', { content: '偏好简洁' });
  const chat = () => api('/chat', 'POST', { sessionId, message: '保存笔记' });
  const received: SseEvent[] = [];
  for await (const event of events(await chat())) {
    received.push(event);
    if (event.type !== 'confirm_request') continue;
    const { id, args } = event.data;
    assert.deepEqual(args, { path: 'note.md', content: '已保存' });
    await assert.rejects(readFile(target), { code: 'ENOENT' });
    assert.equal((await chat()).status, 409);
    assert.equal((await api('/sessions/' + sessionId, 'DELETE')).status, 409);
    assert.equal((await api('/confirm', 'POST', { id, approved: 'false' })).status, 400);
    assert.equal((await api('/confirm', 'POST', { id, approved: true })).status, 200);
    assert.equal((await api('/confirm', 'POST', { id, approved: true })).status, 404);
  }
  assert.deepEqual(received.map(e => e.type), [
    'tool_start', 'tool_result', 'tool_start', 'confirm_request', 'tool_result', 'delta', 'done',
  ]);
  const done = received.at(-1);
  assert.ok(done?.type === 'done');
  const { traceId } = done.data;
  assert.match(traceId, /^tr_[0-9a-f]{12}$/);
  assert.deepEqual(done.data, { sessionId, steps: 3, traceId });
  const traces = await readTraces(config);
  assert.ok(traces.every(row => row.traceId === traceId && row.sessionId === sessionId));
  assert.deepEqual(traces.map(row => row.event), [
    'turn_start', 'llm_step', 'tool_call', 'llm_step', 'tool_call', 'llm_step', 'turn_end',
  ]);
  assert.ok(traces[4]?.event === 'tool_call' && traces[4].tool === 'write_file' && traces[4].ok);
  assert.ok(traces[6]?.event === 'turn_end' && traces[6].status === 'done');
  assert.equal(await readFile(target, 'utf8'), '已保存');
  assert.match(history[0]![0]!.content, /偏好简洁/);
  assert.equal(history[1]!.at(-1)?.content, '偏好简洁');
  const saved = await (await api('/sessions/' + sessionId)).json() as {
    session: SessionSummary; messages: { role: string; content: string }[];
  };
  assert.equal(saved.session.messageCount, 6);
  assert.deepEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  assert.equal(saved.messages.at(-1)?.content, '成功\n🎉');
  await api('/memory', 'PUT', { content: '最新记忆' });
  await Array.fromAsync(events(await chat()));
  assert.match(history.at(-1)![0]!.content, /最新记忆/);
  assert.equal(history.at(-1)!.at(-2)?.content, '成功\n🎉');
});

for (const mode of ['拒绝', '超时', '断开']) {
  test(mode + '不会执行待确认操作，旧确认 ID 随即失效', async (t) => {
    const { api, newSession, config } = await fixture(t, [
      tool('write_file', { path: 'blocked', content: '内容' }), { content: '未执行' },
    ], mode === '超时' ? 60 : 3000);
    const sessionId = await newSession();
    const controller = new AbortController();
    const res = await api('/chat', 'POST', { sessionId, message: '请求写入' }, controller.signal);
    let id = '';
    let result = '';
    const stream = events(res);
    for await (const event of stream) {
      if (event.type === 'tool_result') {
        assert.equal(event.data.ok, false);
        result = event.data.output;
      }
      if (event.type !== 'confirm_request') continue;
      id = event.data.id;
      if (mode === '拒绝') {
        assert.equal((await api('/confirm', 'POST', { id, approved: false })).status, 200);
      } else if (mode === '断开') {
        controller.abort();
        await assert.rejects(stream.next(), { name: 'AbortError' });
        break;
      }
    }
    assert.ok(id);
    if (mode === '断开') {
      for (let i = 0; i < 40; i++) {
        const response = await api('/sessions/' + sessionId, 'DELETE');
        if (response.ok) break;
        assert.equal(response.status, 409);
        await sleep(10);
      }
      assert.equal((await api('/sessions/' + sessionId)).status, 404);
    } else {
      assert.ok(result.includes(mode));
    }
    assert.equal((await api('/confirm', 'POST', { id, approved: true })).status, 404);
    await assert.rejects(readFile(path.join(config.workspaceDir, 'blocked')), { code: 'ENOENT' });
  });
}

test('模型连续请求工具时最多推理 12 次，只发出一个终止错误', async (t) => {
  const { api, newSession, history } = await fixture(t, Array(15).fill(tool('invalid', {})));
  const res = await api('/chat', 'POST', { sessionId: await newSession(), message: '循环' });
  const frames = await Array.fromAsync(events(res));
  assert.equal(history.length, 12);
  assert.equal(frames.filter(e => e.type === 'done' || e.type === 'error').length, 1);
  assert.equal(frames.at(-1)?.type, 'error');
});

test('日志不会回显服务密钥，日志目录异常也不影响对话完成', async (t) => {
  const { config, api, newSession } = await fixture(t, [{ content: '完成' }, { content: '继续' }]);
  const sessionId = await newSession();
  const log = t.mock.method(console, 'log', () => {});
  const res = await api('/chat', 'POST', { sessionId, message: '模拟密钥 ' + config.llmApiKey });
  assert.equal((await Array.fromAsync(events(res))).at(-1)?.type, 'done');
  const rows = await readTraces(config);
  assert.equal(rows.length, 3);
  assert.ok(!JSON.stringify(rows).includes(config.llmApiKey));
  assert.ok(!JSON.stringify(log.mock.calls.map(call => call.arguments)).includes(config.llmApiKey));

  const warn = t.mock.method(console, 'warn', () => {});
  config.tracesDir = path.join(config.sessionsDir, sessionId + '.jsonl');
  const next = await api('/chat', 'POST', { sessionId, message: '继续' });
  assert.equal((await Array.fromAsync(events(next))).at(-1)?.type, 'done');
  assert.ok(warn.mock.callCount() > 0);
});
