import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createWorkspaceGuard, isBlockedWorkspaceEntry } from '../tools/guards/workspace.ts';

describe('workspace 安全守卫', () => {
  let root = '';
  let outside = '';
  let guard: (input?: string) => string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'dabai-ws-guard-'));
    outside = mkdtempSync(join(tmpdir(), 'dabai-ws-outside-'));

    mkdirSync(join(root, 'brain', 'storage'), { recursive: true });
    mkdirSync(join(root, 'brain', 'vault'), { recursive: true });
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'SPEC.md'), '# spec');
    writeFileSync(join(root, 'brain', '.env'), 'LLM_API_KEY=secret');
    writeFileSync(join(root, 'brain', '.env.example'), 'LLM_API_KEY=');
    writeFileSync(join(root, 'brain', 'mcp.config.json'), '{"servers":[]}');
    writeFileSync(join(root, 'brain', 'mcp.config.example.json'), '{"servers":[]}');
    writeFileSync(join(root, 'brain', 'vault', 'llm.settings.json'), '{"apiKey":"sk-secret"}');
    writeFileSync(join(root, 'brain', 'vault', 'wechat.session.json'), '{"botToken":"wx-secret"}');
    writeFileSync(join(root, 'brain', 'storage', 'dabai.db'), 'db');
    writeFileSync(join(root, 'brain', 'storage', 'dabai.db-wal'), 'wal');
    writeFileSync(join(root, 'brain', 'storage', 'dabai.db-shm'), 'shm');
    writeFileSync(join(outside, 'secret.txt'), 'host-secret');

    symlinkSync(join(outside, 'secret.txt'), join(root, 'escape-link.txt'));
    symlinkSync(join(root, 'brain', '.env'), join(root, 'innocent-env.txt'));
    symlinkSync(join(root, 'brain', 'storage', 'dabai.db-wal'), join(root, 'innocent-wal.txt'));
    symlinkSync(join(root, 'brain', 'vault', 'llm.settings.json'), join(root, 'innocent-vault.txt'));

    guard = createWorkspaceGuard(root);
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('允许访问普通工作区文件与 .env.example / mcp.config.example.json', () => {
    assert.equal(guard('docs/SPEC.md'), join(root, 'docs', 'SPEC.md'));
    assert.equal(guard('brain/.env.example'), join(root, 'brain', '.env.example'));
    assert.equal(guard('brain/mcp.config.example.json'), join(root, 'brain', 'mcp.config.example.json'));
  });

  it('拦截 .env、brain/vault 保险柜、mcp.config.json 与全部 SQLite 文件', () => {
    for (const bad of [
      'brain/.env',
      'brain/.env.local',
      'brain/mcp.config.json',
      'brain/vault',
      'brain/vault/llm.settings.json',
      'brain/vault/wechat.session.json',
      'brain/vault/wechat.session.json.123.tmp',
      'brain/storage/dabai.db',
      'brain/storage/dabai.db-wal',
      'brain/storage/dabai.db-shm',
      'brain/storage/dabai.db-journal',
      'brain/storage/test.sqlite',
      'brain/storage/test.sqlite-wal',
    ]) {
      assert.throws(() => guard(bad), /安全策略拦截/);
    }
  });

  it('拦截路径越界与受保护目录', () => {
    assert.throws(() => guard('../outside'), /路径越界/);
    assert.throws(() => guard('.git/config'), /受保护目录/);
    assert.throws(() => guard('node_modules/pkg/index.js'), /受保护目录/);
  });

  it('拦截指向工作区外或敏感文件的符号链接逃逸', () => {
    assert.throws(() => guard('escape-link.txt'), /符号链接/);
    assert.throws(() => guard('innocent-env.txt'), /符号链接/);
    assert.throws(() => guard('innocent-wal.txt'), /符号链接/);
    assert.throws(() => guard('innocent-vault.txt'), /安全策略拦截/);
  });

  it('目录列表过滤器屏蔽隐藏密钥、保险柜与数据库文件但放行示例配置', () => {
    assert.equal(isBlockedWorkspaceEntry('.env'), true);
    assert.equal(isBlockedWorkspaceEntry('.env.production'), true);
    assert.equal(isBlockedWorkspaceEntry('mcp.config.json'), true);
    assert.equal(isBlockedWorkspaceEntry('vault', 'brain'), true);
    assert.equal(isBlockedWorkspaceEntry('dabai.db-wal'), true);
    assert.equal(isBlockedWorkspaceEntry('dabai.db-shm'), true);
    assert.equal(isBlockedWorkspaceEntry('.env.example'), false);
    assert.equal(isBlockedWorkspaceEntry('mcp.config.example.json', 'brain'), false);
    assert.equal(isBlockedWorkspaceEntry('README.md'), false);
  });
});
