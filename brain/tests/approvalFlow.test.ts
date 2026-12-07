import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentProfile } from '@dabai/shared';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-approval-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');

const { sessionStore } = await import('../storage/sessionStore.ts');
const { toolMap } = await import('../tools/registry.ts');
const { writeWorkspaceFileTool } = await import('../tools/builtin/workspace.ts');
const { hashToolArgs, verifyApprovalForExecution } = await import('../vault/approval.ts');

describe('L3 高危参数摘要审批闭环', () => {
  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('规范化参数哈希不受字段顺序影响，篡改任意参数立即失败', () => {
    const h1 = hashToolArgs('write_workspace_file', { path: 'docs/a.md', content: 'hello', mode: 'overwrite' });
    const h2 = hashToolArgs('write_workspace_file', { mode: 'overwrite', content: 'hello', path: 'docs/a.md' });
    const h3 = hashToolArgs('write_workspace_file', { path: 'docs/a.md', content: 'hello!', mode: 'overwrite' });

    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  it('审批单持久化、防篡改校验、实时撤权拦截与防重放原子决议', () => {
    const s = sessionStore.create('审批测试');
    const args = { path: 'docs/demo.md', content: 'test content' };
    const argsHash = hashToolArgs('write_workspace_file', args);

    const apr = sessionStore.createApproval({
      sessionId: s.id,
      agentId: 'agent-1',
      messageId: 'm-1',
      toolCallId: 'tc-1',
      toolName: 'write_workspace_file',
      riskTier: 'L3',
      args,
      argsHash,
      summary: '覆写 docs/demo.md',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const allowedAgent: AgentProfile = {
      id: 'agent-1',
      name: '开发助手',
      tagline: '',
      avatar: 'assistant-sky',
      systemPrompt: 'dev',
      allowedTools: ['read_workspace_file', 'write_workspace_file'],
      schedule: null,
      sessionId: s.id,
      unreadCount: 0,
      isDefault: false,
      createdAt: '',
      updatedAt: '',
    };

    // 正常通过
    assert.equal(verifyApprovalForExecution(apr, allowedAgent, toolMap).ok, true);

    // 参数被篡改 -> 拒绝
    const tampered = { ...apr, args: { path: 'docs/demo.md', content: 'hacked' } };
    const tamperRes = verifyApprovalForExecution(tampered, allowedAgent, toolMap);
    assert.equal(tamperRes.ok, false);
    assert.match(tamperRes.reason ?? '', /参数摘要/);

    // 实时撤权 -> 拒绝
    const revokedAgent = { ...allowedAgent, allowedTools: ['read_workspace_file'] };
    const revokeRes = verifyApprovalForExecution(apr, revokedAgent, toolMap);
    assert.equal(revokeRes.ok, false);
    assert.match(revokeRes.reason ?? '', /权限重算拦截/);

    // 原子决议防重放：首次成功、二次返回 false
    assert.equal(sessionStore.resolveApproval(apr.id, 'approved', 'ok'), true);
    assert.equal(sessionStore.resolveApproval(apr.id, 'approved', 'duplicate'), false);
  });

  it('超时审批单自动标记 expired 并解除挂起状态', () => {
    const s = sessionStore.create('过期测试');
    const args = { path: 'docs/old.md', content: 'old' };
    const apr = sessionStore.createApproval({
      sessionId: s.id,
      agentId: 'dabai',
      messageId: 'm-2',
      toolCallId: 'tc-2',
      toolName: 'write_workspace_file',
      riskTier: 'L3',
      args,
      argsHash: hashToolArgs('write_workspace_file', args),
      summary: '覆写 docs/old.md',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    assert.equal(sessionStore.getPendingApprovalForSession(s.id), null);
    assert.equal(sessionStore.getApproval(apr.id)?.status, 'expired');
  });

  it('write_workspace_file 即使直接执行也受工作区安全守卫强制拦截', async () => {
    assert.equal(writeWorkspaceFileTool.riskTier, 'L3');
    await assert.rejects(
      () => writeWorkspaceFileTool.execute({ path: 'brain/.env', content: 'HACK=1' }, { sessionId: 's-1' }),
      /安全策略拦截/,
    );
    await assert.rejects(
      () => writeWorkspaceFileTool.execute({ path: 'brain/storage/dabai.db-wal', content: 'x' }, { sessionId: 's-1' }),
      /安全策略拦截/,
    );
    await assert.rejects(
      () => writeWorkspaceFileTool.execute({ path: '../escape.txt', content: 'x' }, { sessionId: 's-1' }),
      /路径越界/,
    );
  });
});
