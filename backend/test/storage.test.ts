import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AppConfig } from '../src/config/env.js';
import { loadMemory, saveMemory } from '../src/memory/loader.js';
import {
  appendMessages, createSession, deleteSession, getSession, isSessionId, listSessions,
} from '../src/store/jsonl.js';
import type { ChatMessage } from '../src/types/index.js';

async function fixture(t: TestContext): Promise<AppConfig> {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'dabai-storage-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const dataDir = path.join(repoRoot, 'data');
  return {
    repoRoot, dataDir, workspaceDir: repoRoot,
    tracesDir: path.join(dataDir, 'traces'),
    sessionsDir: path.join(dataDir, 'sessions'),
    skillsDir: path.join(dataDir, 'skills'),
    memoryFile: path.join(dataDir, 'MEMORY.md'),
    port: 0, llmApiKey: '', llmBaseUrl: '', llmModel: '', confirmTimeoutMs: 100,
  };
}

test('JSONL 保留多轮消息和工具记录，按更新时间排序，删除后不会被追加操作复活', async (t) => {
  const config = await fixture(t);
  assert.deepEqual(await listSessions(config), []);
  const first = await createSession(config);
  const second = await createSession(config, '自定义标题');
  assert.equal(first.title, '新对话');
  const file = path.join(config.sessionsDir, first.id + '.jsonl');
  const header = (await readFile(file, 'utf8')).trimEnd();
  assert.equal(JSON.parse(header).type, 'meta');
  await writeFile(file, header); // 模拟外部编辑器去掉了末行换行符。

  const createdAt = new Date(Date.now() + 60_000).toISOString();
  const messages: ChatMessage[] = [
    { id: '1', role: 'user', content: '查看\n简报', createdAt },
    { id: '2', role: 'assistant', content: '', createdAt,
      toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] },
    { id: '3', role: 'tool', name: 'read_file', toolCallId: 'c1', content: '内容', createdAt },
    { id: '4', role: 'assistant', content: '回复', createdAt },
  ];
  await appendMessages(config, first.id, messages.slice(0, 3));
  await appendMessages(config, first.id, messages.slice(3));
  await appendMessages(config, second.id, [{ ...messages[0]!, createdAt: second.createdAt }]);
  const record = await getSession(config, first.id);
  assert.deepEqual(record?.messages, messages);
  assert.deepEqual(record?.session, { ...first, title: '查看 简报', updatedAt: createdAt, messageCount: 4 });
  const sessions = await listSessions(config);
  assert.deepEqual(sessions.map((s) => s.title), ['查看 简报', '自定义标题']);
  assert.equal(await deleteSession(config, first.id), true);
  assert.equal(await deleteSession(config, first.id), false);
  await assert.rejects(appendMessages(config, first.id, messages));
  assert.equal(await getSession(config, first.id), null);
});

test('拒绝非法会话 ID，单个损坏文件不影响会话列表', async (t) => {
  const config = await fixture(t);
  const session = await createSession(config);
  assert.equal(isSessionId('Ab-1_23'), true);
  for (const id of ['', '.', '..', '../outside', '/tmp', 'a\\b', 'a.jsonl', 'a'.repeat(250)]) {
    assert.equal(isSessionId(id), false);
    await assert.rejects(getSession(config, id));
    await assert.rejects(deleteSession(config, id));
  }
  await writeFile(path.join(config.sessionsDir, 'broken.jsonl'), '{');
  await writeFile(path.join(config.sessionsDir, 'empty.jsonl'), '');
  await assert.rejects(getSession(config, 'broken'));
  assert.deepEqual(await listSessions(config), [session]);
});

test('记忆原样读写，可清空，只返回有效的技能简介', async (t) => {
  const config = await fixture(t);
  assert.deepEqual(await loadMemory(config), { content: '', skills: [] });
  const text = '# 记忆\n\n  - 中文\n';
  await saveMemory(config, text);
  assert.equal(await readFile(config.memoryFile, 'utf8'), text);
  for (const [folder, content] of [
    ['daily', '---\r\nname: daily\r\ndescription: "简报: 今日"\r\n---\r\n详细步骤'],
    ['missing', '---\nname: missing\n---\n'],
    ['broken', '---\nname: [\n---\n'],
  ] as const) {
    const dir = path.join(config.skillsDir, folder);
    await mkdir(dir);
    await writeFile(path.join(dir, 'SKILL.md'), content);
  }
  assert.deepEqual(await loadMemory(config), {
    content: text,
    skills: [{ name: 'daily', description: '简报: 今日', path: 'data/skills/daily/SKILL.md' }],
  });
  await saveMemory(config, '');
  assert.equal((await loadMemory(config)).content, '');
  assert.deepEqual((await readdir(config.dataDir)).sort(), ['MEMORY.md', 'skills']);
});

test('拒绝符号链接指向的数据文件和数据目录', async (t) => {
  const config = await fixture(t);
  const outside = path.join(config.repoRoot, 'outside');
  await writeFile(outside, '禁止覆盖');
  await listSessions(config);
  await symlink(outside, path.join(config.sessionsDir, 'alias.jsonl'));
  await assert.rejects(getSession(config, 'alias'));
  await assert.rejects(deleteSession(config, 'alias'));
  await assert.rejects(appendMessages(config, 'alias', []));
  await symlink(outside, config.memoryFile);
  await assert.rejects(loadMemory(config));
  await assert.rejects(saveMemory(config, '写入'));
  assert.equal(await readFile(outside, 'utf8'), '禁止覆盖');
  await rm(config.sessionsDir, { recursive: true });
  await symlink(config.repoRoot, config.sessionsDir);
  await assert.rejects(createSession(config));
});
