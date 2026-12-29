import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import type { AppConfig } from '../src/config/env.js';
import { executeTool, toolSpecs } from '../src/tools/index.js';

async function fixture(t: TestContext) {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'dabai-tools-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const dataDir = path.join(repoRoot, 'data');
  const config: AppConfig = {
    port: 0, repoRoot, dataDir, workspaceDir: path.join(repoRoot, 'work'),
    tracesDir: path.join(dataDir, 'traces'),
    sessionsDir: path.join(dataDir, 'sessions'), skillsDir: path.join(dataDir, 'skills'),
    memoryFile: path.join(dataDir, 'MEMORY.md'), llmApiKey: 'fake-model-secret',
    llmBaseUrl: '', llmModel: '', confirmTimeoutMs: 1000,
  };
  await mkdir(config.workspaceDir);
  await mkdir(path.join(config.skillsDir, 'brief'), { recursive: true });
  const call = (name: string, args: Record<string, unknown>, approved = false,
    signal = new AbortController().signal) => executeTool(config, name, args, approved, signal);
  return { config, call };
}

test('only two tools are automatic and approval must be an explicit boolean', async (t) => {
  const { call } = await fixture(t);
  assert.deepEqual(toolSpecs.filter((s) => s.tier === 'auto').map((s) => s.name).sort(),
    ['read_file', 'web_fetch']);
  for (const approval of [false, 'true' as unknown as boolean]) {
    assert.equal((await call('write_file', { path: 'demo', content: 'no' }, approval)).ok, false);
    assert.equal((await call('run_bash', { command: 'touch demo' }, approval)).ok, false);
  }
  assert.equal((await call('read_file', { path: 'demo' })).ok, false);
  assert.equal((await call('write_file', { path: 'demo', content: 123 }, true)).ok, false);
  assert.equal((await call('unknown', {}, true)).ok, false);
});

test('supports workspace files, repo-relative memory, read-only skills and bounded, redacted results', async (t) => {
  const { call, config } = await fixture(t);
  for (const name of ['nested/note.md', 'data/MEMORY.md']) {
    for (const content of ['你好', '']) {
      assert.equal((await call('write_file', { path: name, content }, true)).ok, true);
      assert.deepEqual(await call('read_file', { path: name }), { ok: true, output: content });
    }
  }
  assert.equal(await readFile(config.memoryFile, 'utf8'), '');
  const skill = 'data/skills/brief/SKILL.md';
  await writeFile(path.join(config.repoRoot, skill), config.llmApiKey + 'x'.repeat(50000));
  for (const workspace of [config.workspaceDir, config.repoRoot]) {
    config.workspaceDir = workspace;
    const result = await call('read_file', { path: skill });
    assert.equal(result.ok, true);
    assert.doesNotMatch(result.output, /fake-model-secret/);
    assert.match(result.output, /截断/);
    assert.ok(result.output.length < 17000);
    assert.equal((await call('write_file', { path: skill, content: 'no' }, true)).ok, false);
  }
});

test('rejects path escapes, sensitive files, symlinks, and hard links on reads and writes', async (t) => {
  const { call, config } = await fixture(t);
  const outside = path.join(config.repoRoot, 'outside');
  await writeFile(outside, 'private');
  for (const file of ['.env.local', '.git', 'id_ed25519']) {
    await writeFile(path.join(config.workspaceDir, file), 'private');
  }
  await symlink(outside, path.join(config.workspaceDir, 'alias'));
  await symlink(config.repoRoot, path.join(config.workspaceDir, 'parent'));
  await link(outside, path.join(config.workspaceDir, 'linked'));
  for (const file of ['../outside', outside, 'parent/outside', 'parent/sub/new',
    'alias', 'linked', '.env.local', '.git', 'id_ed25519']) {
    assert.equal((await call('read_file', { path: file })).ok, false, file);
    assert.equal((await call('write_file', { path: file, content: 'no' }, true)).ok, false, file);
  }
  assert.equal(await readFile(outside, 'utf8'), 'private');
  assert.equal((await call('run_bash', { command: 'pwd', cwd: 'parent' }, true)).ok, false);
});

test('Bash respects cwd, limits the environment and output, and reports errors', async (t) => {
  const { call, config } = await fixture(t);
  await mkdir(path.join(config.workspaceDir, 'sub'));
  process.env.DABAI_TEST_SECRET = 'private';
  t.after(() => { delete process.env.DABAI_TEST_SECRET; });
  const command = 'printf "%s" "$DABAI_TEST_SECRET"; basename "$PWD"';
  assert.deepEqual(await call('run_bash', { cwd: 'sub', command }, true), { ok: true, output: 'sub\n' });
  assert.equal((await call('run_bash', { cwd: '..', command }, true)).ok, false);
  const failed = await call('run_bash', { command: 'echo failure >&2; exit 2' }, true);
  assert.equal(failed.ok, false);
  assert.match(failed.output, /failure/);
  const large = await call('run_bash', { command: 'printf "%050000d" 1' }, true);
  assert.match(large.output, /截断/);
  assert.ok(large.output.length < 17000);
});

test('Bash cancels running pipelines on disconnect and timeout', { timeout: 3000 }, async (t) => {
  const { call } = await fixture(t);
  const args = { command: 'sleep 10 | cat' };
  const result = await call('run_bash', args, true, AbortSignal.timeout(75));
  assert.deepEqual(result, { ok: false, output: '操作已取消' });
  const timeout = AbortSignal.timeout(75);
  t.mock.method(AbortSignal, 'timeout', () => timeout);
  assert.match((await call('run_bash', args, true)).output, /超时/);
});

test('rejects non-public literal URLs before opening a connection', async (t) => {
  const { call } = await fixture(t);
  const unexpected = () => { throw new Error('unexpected network access'); };
  const get = t.mock.method(http, 'get', unexpected);
  const getSecure = t.mock.method(https, 'get', unexpected);
  for (const url of ['file:///etc/hosts', 'https://user:pass@site.invalid', 'http://localhost',
    'http://127.1', 'http://0x7f000001', 'http://169.254.169.254', 'http://10.0.0.1',
    'http://[::1]', 'https://[::ffff:127.0.0.1]', 'http://[64:ff9b::7f00:1]', 'http://[fc00::1]']) {
    assert.equal((await call('web_fetch', { url })).ok, false, url);
  }
  assert.equal(get.mock.callCount() + getSecure.mock.callCount(), 0);
});

test('web_fetch checks the socket lookup, refuses redirects and caps responses offline', async (t) => {
  const { call } = await fixture(t);
  const args = { url: 'http://site.invalid/test' };
  let addresses = [{ address: '1.1.1.1', family: 4 }, { address: '10.0.0.1', family: 4 }];
  const resolve = t.mock.method(dns, 'lookup', (
    _host: string, _opts: dns.LookupAllOptions, cb: (error: null, result: dns.LookupAddress[]) => void,
  ) => cb(null, addresses));
  let statusCode = 200;
  const get = t.mock.method(http, 'get', (url: URL, options: http.RequestOptions, cb: (res: Readable) => void) => {
    const request = new EventEmitter();
    queueMicrotask(() => options.lookup!(url.hostname, { all: true }, (error, ips) => {
      if (error) return request.emit('error', error);
      assert.deepEqual(ips, addresses);
      cb(Object.assign(Readable.from([Buffer.alloc(50000, 65)]), {
        statusCode, headers: { location: 'http://localhost' },
      }));
    }));
    return request;
  });
  assert.match((await call('web_fetch', args)).output, /公网/);
  addresses = addresses.slice(0, 1);
  statusCode = 302;
  assert.deepEqual(await call('web_fetch', args), { ok: false, output: 'HTTP 302' });
  statusCode = 200;
  const result = await call('web_fetch', args);
  assert.equal(result.ok, true);
  assert.match(result.output, /截断/);
  assert.equal(get.mock.callCount(), 3);
  assert.equal(resolve.mock.callCount(), 3);
});
