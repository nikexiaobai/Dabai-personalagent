import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-memory-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');
process.env.DABAI_MEMORY_DIR = join(tmpDir, 'store');

const { sessionStore } = await import('../storage/sessionStore.ts');
const {
  appendMemoryBullet,
  buildMemoryPrompt,
  canonicalizeMemoryUri,
  deleteMemory,
  ensureMemoryStore,
  governMemories,
  purgeAgentMemories,
  readMemory,
  searchMemory,
  upsertMemory,
  uriToFilePath,
} = await import('../memory/store.ts');
const { memoryWriteTool } = await import('../tools/builtin/memory.ts');
const { normalizeToolOutput } = await import('../tools/types.ts');

describe('memory/store CAS 原子写入、中文 Trigram 检索、角色隔离与定期治理', () => {
  before(() => {
    upsertMemory({
      uri: 'dabai://projects/cas-check',
      scope: 'global',
      scene: 'project',
      tier: 'L1',
      summary: '初始版本摘要',
      body: '# v1 正文\n安全基线内容与中文子串测试',
    });
  });

  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('CAS 版本匹配时递增版本号并更新磁盘文件', () => {
    const updated = upsertMemory({
      uri: 'dabai://projects/cas-check',
      scope: 'global',
      scene: 'project',
      tier: 'L1',
      summary: '更新后摘要',
      body: '# v2 正文\n支持高危参数摘要防篡改校验与中文检索',
      expectedVersion: 1,
    });
    assert.equal(updated.version, 2);
    const { content } = readMemory('dabai://projects/cas-check', { trackHit: false });
    assert.match(content, /v2 正文/);
  });

  it('CAS 版本冲突时抛出冲突异常，且绝不脏写覆盖磁盘原文件', () => {
    const file = uriToFilePath('dabai://projects/cas-check');
    const beforeDisk = readFileSync(file, 'utf8');

    assert.throws(
      () =>
        upsertMemory({
          uri: 'dabai://projects/cas-check',
          scene: 'project',
          tier: 'L1',
          summary: '恶意旧版本覆盖',
          body: '# 已被污染的内容',
          expectedVersion: 1,
        }),
      /CAS/,
    );

    const afterDisk = readFileSync(file, 'utf8');
    assert.equal(afterDisk, beforeDisk);
  });

  it('拦截非法越界 URI', () => {
    assert.throws(() => uriToFilePath('dabai://../../etc/passwd'), /非法记忆 URI/);
    assert.throws(() => uriToFilePath('dabai://'), /非法记忆 URI/);
  });

  it('中文 Trigram 全文检索可命中长句中的任意中文子串，短词自动兜底', () => {
    const trigramHits = searchMemory('参数摘要防篡改');
    assert.ok(trigramHits.some((h) => h.uri === 'dabai://projects/cas-check'));

    const shortHits = searchMemory('更新');
    assert.ok(shortHits.some((h) => h.uri === 'dabai://projects/cas-check'));
  });

  it('角色作用域隔离：专项助手私有记忆对其他助手与大白严格不可见', async () => {
    upsertMemory({
      uri: 'dabai://agents/agent-alpha/notes',
      scope: 'agent:agent-alpha',
      scene: 'project',
      tier: 'L1',
      summary: '健身专项助手私有训练计划',
      body: '# 训练计划\n- 每周三硬拉五组冲刺记录',
    });

    // agent-alpha 可搜索、可读取，且 L1 摘要出现在其上下文装配中（不泄露全文）
    assert.ok(searchMemory('硬拉五组冲刺', { agentId: 'agent-alpha' }).some((m) => m.uri.includes('agent-alpha')));
    assert.match(readMemory('dabai://agents/agent-alpha/notes', { agentId: 'agent-alpha', trackHit: false }).content, /硬拉/);
    assert.match(buildMemoryPrompt({ agentId: 'agent-alpha' }), /健身专项助手私有训练计划/);
    assert.ok(!buildMemoryPrompt({ agentId: 'agent-alpha' }).includes('硬拉五组冲刺'));

    // agent-beta 与主力 dabai 既搜不到、也不会装配到提示词、直接读也会被权限拦截
    assert.equal(searchMemory('硬拉五组冲刺', { agentId: 'agent-beta' }).length, 0);
    assert.equal(searchMemory('硬拉五组冲刺', { agentId: 'dabai' }).length, 0);
    assert.ok(!buildMemoryPrompt({ agentId: 'agent-beta' }).includes('健身专项助手私有训练计划'));
    assert.throws(
      () => readMemory('dabai://agents/agent-alpha/notes', { agentId: 'agent-beta', trackHit: false }),
      /权限隔离/,
    );

    // memory_write 工具对专项助手自动落入私有 scope
    const receipt = normalizeToolOutput(
      await memoryWriteTool.execute(
        { scene: 'intention', fact: '下周五完成马拉松配速测试', expiresInDays: 10 },
        { sessionId: 's-alpha', agentId: 'agent-alpha' },
      ),
    ).text;
    assert.match(receipt, /私有/);
    assert.ok(searchMemory('马拉松配速', { agentId: 'agent-alpha' }).length > 0);
    assert.equal(searchMemory('马拉松配速', { agentId: 'agent-beta' }).length, 0);
  });

  it('定期治理自动清理过期整条记忆、单条过期目标与重复条目', () => {
    upsertMemory({
      uri: 'dabai://temp/expired-file',
      scope: 'global',
      scene: 'intention',
      tier: 'L1',
      summary: '整篇已过期记忆',
      body: '# 过期内容',
      expiresAt: '2020-01-01T00:00:00.000Z',
    });

    upsertMemory({
      uri: 'dabai://temp/mixed-bullets',
      scope: 'global',
      scene: 'intention',
      tier: 'L1',
      summary: '混合条目过期与去重测试',
      body: [
        '# 近期目标',
        '- 旧待办A [有效期至 2020-05-01]',
        '- 长期保留任务 [有效期至 2099-12-31]',
        '- 长期保留任务 [有效期至 2099-12-31]',
      ].join('\n'),
    });

    appendMemoryBullet({
      uri: 'dabai://temp/mixed-bullets',
      scope: 'global',
      scene: 'intention',
      tier: 'L1',
      summary: '混合条目过期与去重测试',
      bullet: '新待办B',
      bulletExpiresAt: '2099-06-01T00:00:00.000Z',
    });

    const gov = governMemories(Date.parse('2026-12-04T12:00:00+08:00'));
    assert.equal(gov.expiredRemoved, 1);
    assert.equal(gov.bulletsPruned, 1);
    assert.equal(gov.deduplicatedFiles, 1);

    assert.throws(() => readMemory('dabai://temp/expired-file'), /未找到记忆条目/);
    const { content } = readMemory('dabai://temp/mixed-bullets', { trackHit: false });
    assert.ok(!content.includes('旧待办A'));
    assert.equal(content.match(/长期保留任务/g)?.length, 1);
    assert.ok(content.includes('新待办B'));
  });

  it('支持安全删除记忆条目，且删掉默认种子后重启初始化绝不复活', () => {
    const deleted = deleteMemory('dabai://projects/cas-check');
    assert.equal(deleted, true);
    assert.throws(() => readMemory('dabai://projects/cas-check'), /未找到记忆条目/);

    // 删除默认种子记忆并模拟后端重启重新执行 ensureMemoryStore
    const seedUri = 'dabai://projects/dabai/overview';
    assert.equal(deleteMemory(seedUri), true);
    ensureMemoryStore({ forceCheck: true });
    assert.equal(sessionStore.getMemoryMeta(seedUri), null);
    assert.throws(() => readMemory(seedUri), /未找到记忆条目/);
  });

  it('三层装配严格区分：L0 带正文、L1 只带摘要、L2 隐藏不注入', () => {
    upsertMemory({
      uri: 'dabai://test/tier-l0',
      scene: 'profile',
      tier: 'L0',
      summary: 'L0摘要标识',
      body: '# L0正文核心内容_UNIQUE_L0',
    });
    upsertMemory({
      uri: 'dabai://test/tier-l1',
      scene: 'project',
      tier: 'L1',
      summary: 'L1摘要标识_UNIQUE_L1_SUMMARY',
      body: '# L1详细正文_SHOULD_NOT_LOAD_AT_START',
    });
    upsertMemory({
      uri: 'dabai://test/tier-l2',
      scene: 'project',
      tier: 'L2',
      summary: 'L2归档摘要_SHOULD_STAY_HIDDEN',
      body: '# L2隐藏正文_SHOULD_STAY_HIDDEN',
    });

    const prompt = buildMemoryPrompt({ agentId: 'dabai', maxChars: 6000 });
    assert.match(prompt, /L0正文核心内容_UNIQUE_L0/);
    assert.match(prompt, /L1摘要标识_UNIQUE_L1_SUMMARY/);
    assert.doesNotMatch(prompt, /L1详细正文_SHOULD_NOT_LOAD_AT_START/);
    assert.doesNotMatch(prompt, /L2归档摘要_SHOULD_STAY_HIDDEN/);
    assert.doesNotMatch(prompt, /L2隐藏正文_SHOULD_STAY_HIDDEN/);
  });

  it('URI 规范化防重复键碰撞、已删条目 CAS 冲突拦截与删除角色时级联清理私有记忆', () => {
    assert.equal(canonicalizeMemoryUri('dabai://profile/preferences.md'), 'dabai://profile/preferences');
    assert.equal(canonicalizeMemoryUri('profile/preferences'), 'dabai://profile/preferences');
    assert.throws(() => canonicalizeMemoryUri('dabai://profile/'), /非法记忆 URI/);

    upsertMemory({
      uri: 'dabai://projects/canonical-demo.md',
      scene: 'project',
      tier: 'L1',
      summary: '规范化写入 v1',
      body: '# v1',
    });
    const v2 = upsertMemory({
      uri: 'projects/canonical-demo',
      scene: 'project',
      tier: 'L1',
      summary: '规范化写入 v2',
      body: '# v2',
      expectedVersion: 1,
    });
    assert.equal(v2.uri, 'dabai://projects/canonical-demo');
    assert.equal(v2.version, 2);

    // 删除后若旧写者仍携带 expectedVersion=2 提交，必须抛出 CAS 冲突而绝不能静默复活为 v1
    assert.equal(deleteMemory('dabai://projects/canonical-demo'), true);
    assert.throws(
      () =>
        upsertMemory({
          uri: 'dabai://projects/canonical-demo',
          scene: 'project',
          tier: 'L1',
          summary: '并发旧写',
          body: '# stale',
          expectedVersion: 2,
        }),
      /CAS/,
    );

    // 删除专项助手时清理其私有 scope 记忆
    upsertMemory({
      uri: 'dabai://agents/agent-temp/notes',
      scope: 'agent:agent-temp',
      scene: 'project',
      tier: 'L1',
      summary: '待清理私有记忆',
      body: '# 私有笔记',
    });
    assert.equal(purgeAgentMemories('agent-temp'), 1);
    assert.throws(() => readMemory('dabai://agents/agent-temp/notes'), /未找到记忆条目/);
  });
});
