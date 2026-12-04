import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';

export const WORKSPACE_ROOT = resolve(import.meta.dirname, '..', '..', '..');

export const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.pnpm-store']);

const BLOCKED_DB_RE = /\.(db|sqlite|sqlite3)(-(wal|shm|journal))?$/i;

export function isBlockedSecretFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower === '.env') return true;
  if (lower.startsWith('.env.') && lower !== '.env.example') return true;
  if (BLOCKED_DB_RE.test(lower)) return true;
  return false;
}

export function isBlockedWorkspaceEntry(name: string): boolean {
  return BLOCKED_DIRS.has(name) || name === '.DS_Store' || isBlockedSecretFile(name);
}

function assertInsideRoot(root: string, candidate: string, message: string): string {
  const rel = relative(root, candidate);
  if (rel.startsWith('..') || isAbsolute(rel) || resolve(root, rel) !== candidate) {
    throw new Error(message);
  }
  return rel;
}

export function createWorkspaceGuard(rootDir: string) {
  const root = resolve(rootDir);
  const realRoot = existsSync(root) ? realpathSync(root) : root;

  function assertRealPathSafe(target: string): void {
    let probe = target;
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) return;
      probe = parent;
    }
    const real = realpathSync(probe);
    const realRel = assertInsideRoot(
      realRoot,
      real,
      '安全策略拦截：符号链接指向项目工作区外部路径',
    );
    if (realRel && realRel.split(/[\\/]/).some((seg) => BLOCKED_DIRS.has(seg))) {
      throw new Error('安全策略拦截：符号链接指向受保护目录');
    }
    if (probe === target && isBlockedSecretFile(basename(real))) {
      throw new Error('安全策略拦截：禁止工具通过符号链接读取密钥或数据库文件');
    }
  }

  return function guardPath(input = '.'): string {
    const target = resolve(root, input);
    const rel = assertInsideRoot(root, target, '路径越界：仅允许访问项目工作区内文件');

    if (rel && rel.split(/[\\/]/).some((seg) => BLOCKED_DIRS.has(seg))) {
      throw new Error('禁止访问受保护目录');
    }
    if (isBlockedSecretFile(basename(target))) {
      throw new Error('安全策略拦截：禁止工具读取密钥或数据库文件');
    }

    assertRealPathSafe(target);
    return target;
  };
}

export const safeWorkspacePath = createWorkspaceGuard(WORKSPACE_ROOT);
