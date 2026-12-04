import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-session-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');

const { sessionStore } = await import('../storage/sessionStore.ts');

describe('sessionStore 单写者锁、幂等键与崩溃恢复', () => {
  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('单写者锁互斥抢占、续期与释放', () => {
    const s = sessionStore.create('锁测试会话');
    const token1 = sessionStore.acquireLock(s.id, 'owner-a', 5_000);
    assert.equal(token1, 1);

    // 未过期前另一个写者无法抢占
    assert.equal(sessionStore.acquireLock(s.id, 'owner-b', 5_000), null);

    // 续期与正常释放后允许下一次抢占且 fencingToken 单调递增
    sessionStore.renewLock(s.id, 'owner-a', token1!, 10_000);
    sessionStore.releaseLock(s.id, token1!, 'completed');

    const token2 = sessionStore.acquireLock(s.id, 'owner-b', 5_000);
    assert.equal(token2, 2);
    sessionStore.releaseLock(s.id, token2!, 'idle');
  });

  it('幂等键去重返回首次持久化结果', () => {
    const s = sessionStore.create('幂等测试');
    sessionStore.saveIdempotent('req-123', s.id, { accepted: true, delivery: 'prompt' });
    const cached = sessionStore.getIdempotent<{ accepted: boolean; delivery: string }>('req-123');
    assert.deepEqual(cached, { accepted: true, delivery: 'prompt' });
    assert.equal(sessionStore.getIdempotent('req-not-exists'), null);
  });

  it('启动崩溃恢复：普通中断回到 idle，未闭合 L2 工具意图冻结为 error', () => {
    const sNormal = sessionStore.create('普通中断');
    const t1 = sessionStore.acquireLock(sNormal.id, 'crashed-pid')!;
    sessionStore.addMessage(sNormal.id, { id: 'm-norm', role: 'assistant', content: '半截内容', status: 'streaming' });
    sessionStore.checkpoint(sNormal.id, 'run-1', 'running', t1, '普通流式执行');

    const sRisk = sessionStore.create('高危中断');
    const t2 = sessionStore.acquireLock(sRisk.id, 'crashed-pid')!;
    sessionStore.addMessage(sRisk.id, { id: 'm-risk', role: 'assistant', content: '', status: 'streaming' });
    sessionStore.checkpoint(sRisk.id, 'run-2', 'running', t2, '准备执行 sandbox_exec [L2]', {
      kind: 'tool_intent',
      toolCallId: 'tc-1',
      toolName: 'sandbox_exec',
      riskTier: 'L2',
      args: { command: 'echo hi' },
    });

    const recovered = sessionStore.recoverOnStartup();
    assert.equal(recovered, 2);

    const normalDetail = sessionStore.getDetail(sNormal.id)!;
    assert.equal(normalDetail.status, 'idle');
    assert.match(normalDetail.messages[0].content, /安全回收/);

    const riskDetail = sessionStore.getDetail(sRisk.id)!;
    assert.equal(riskDetail.status, 'error');
    assert.match(riskDetail.messages[0].content, /禁止盲目重试/);
  });
});
