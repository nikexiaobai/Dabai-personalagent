import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-memory-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');
process.env.DABAI_MEMORY_DIR = join(tmpDir, 'store');

const { sessionStore } = await import('../storage/sessionStore.ts');
const { deleteMemory, readMemory, searchMemory, upsertMemory, uriToFilePath } = await import('../memory/store.ts');

describe('memory/store CAS 原子写入与路径防护', () => {
  before(() => {
    upsertMemory({
      uri: 'dabai://projects/cas-check',
      scene: 'project',
      tier: 'L1',
      summary: '初始版本摘要',
      body: '# v1 正文\n安全基线内容',
    });
  });

  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('CAS 版本匹配时递增版本号并更新磁盘文件', () => {
    const updated = upsertMemory({
      uri: 'dabai://projects/cas-check',
      scene: 'project',
      tier: 'L1',
      summary: '更新后摘要',
      body: '# v2 正文\n已成功升级',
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

  it('支持检索并安全删除记忆条目', () => {
    const hits = searchMemory('升级');
    assert.ok(hits.some((h) => h.uri === 'dabai://projects/cas-check'));

    const deleted = deleteMemory('dabai://projects/cas-check');
    assert.equal(deleted, true);
    assert.throws(() => readMemory('dabai://projects/cas-check'), /未找到记忆条目/);
  });
});
