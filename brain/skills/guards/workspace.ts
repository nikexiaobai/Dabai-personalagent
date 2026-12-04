import { basename, relative, resolve } from 'node:path';

export const WORKSPACE_ROOT = resolve(import.meta.dirname, '..', '..', '..');

export const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.pnpm-store']);

export function isBlockedWorkspaceEntry(name: string): boolean {
  return BLOCKED_DIRS.has(name) || name === '.DS_Store' || name.startsWith('.env');
}

export function safeWorkspacePath(input = '.'): string {
  const target = resolve(WORKSPACE_ROOT, input);
  const rel = relative(WORKSPACE_ROOT, target);
  if (rel.startsWith('..') || resolve(WORKSPACE_ROOT, rel) !== target) {
    throw new Error('路径越界：仅允许访问项目工作区内文件');
  }
  if (rel.split(/[\\/]/).some((seg) => BLOCKED_DIRS.has(seg))) {
    throw new Error('禁止访问受保护目录');
  }
  const name = basename(target).toLowerCase();
  if (
    name === '.env' ||
    (name.startsWith('.env.') && name !== '.env.example') ||
    name.endsWith('.db') ||
    name.endsWith('.sqlite')
  ) {
    throw new Error('安全策略拦截：禁止工具读取密钥或数据库文件');
  }
  return target;
}
