import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';

export const WORKSPACE_ROOT = resolve(import.meta.dirname, '..', '..', '..');

export const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.pnpm-store']);

const BLOCKED_DB_RE = /\.(db|sqlite|sqlite3)(-(wal|shm|journal))?$/i;
const BLOCKED_SECRET_JSON_RE = /\.(settings|session)\.json(\..*\.tmp)?$/i;

export function isBlockedSecretFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower === '.env') return true;
  if (lower.startsWith('.env.') && lower !== '.env.example') return true;
  if (BLOCKED_DB_RE.test(lower)) return true;
  if (lower === 'mcp.config.json' || lower.startsWith('mcp.config.json.')) return true;
  if (BLOCKED_SECRET_JSON_RE.test(lower)) return true;
  if (lower.endsWith('.tmp')) return true;
  return false;
}

export function isBlockedRelativePath(relPath: string): boolean {
  if (!relPath) return false;
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;
  const lower = norm.toLowerCase();
  if (lower === 'brain/vault' || lower.startsWith('brain/vault/')) return true;
  const segments = norm.split('/');
  if (segments.some((seg) => BLOCKED_DIRS.has(seg))) return true;
  return isBlockedSecretFile(segments[segments.length - 1]);
}

export function isBlockedWorkspaceEntry(name: string, parentRelPath = ''): boolean {
  if (BLOCKED_DIRS.has(name) || name === '.DS_Store' || isBlockedSecretFile(name)) return true;
  const combined = parentRelPath ? `${parentRelPath.replace(/\\/g, '/')}/${name}` : name;
  return isBlockedRelativePath(combined);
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
    const normRealRel = realRel.replace(/\\/g, '/').toLowerCase();
    if (normRealRel === 'brain/vault' || normRealRel.startsWith('brain/vault/')) {
      throw new Error('安全策略拦截：禁止工具访问密钥保险柜目录 brain/vault');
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
    const normRel = rel.replace(/\\/g, '/').toLowerCase();
    if (normRel === 'brain/vault' || normRel.startsWith('brain/vault/')) {
      throw new Error('安全策略拦截：禁止工具访问密钥保险柜目录 brain/vault');
    }
    if (isBlockedSecretFile(basename(target))) {
      throw new Error('安全策略拦截：禁止工具读取密钥或数据库文件');
    }

    assertRealPathSafe(target);
    return target;
  };
}

export const safeWorkspacePath = createWorkspaceGuard(WORKSPACE_ROOT);
