import { readdir, readFile } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<string>;
}

const ROOT = resolve(import.meta.dirname, '..', '..');
const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.pnpm-store']);

function safePath(input = '.'): string {
  const target = resolve(ROOT, input);
  const rel = relative(ROOT, target);
  if (rel.startsWith('..') || resolve(ROOT, rel) !== target) {
    throw new Error('路径越界：仅允许访问项目工作区内文件');
  }
  if (rel.split(/[\\/]/).some((seg) => BLOCKED_DIRS.has(seg))) {
    throw new Error('禁止访问受保护目录');
  }
  const name = basename(target).toLowerCase();
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example') || name.endsWith('.db') || name.endsWith('.sqlite')) {
    throw new Error('安全策略拦截：禁止工具读取密钥或数据库文件');
  }
  return target;
}

export const tools: AgentTool[] = [
  {
    name: 'get_current_time',
    description: '获取当前日期与时间',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      const now = new Date();
      return now.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, dateStyle: 'full', timeStyle: 'medium' });
    },
  },
  {
    name: 'list_workspace_files',
    description: '列出当前项目指定相对路径下的文件和目录（只读）',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对项目根目录路径，默认 "."' } },
      additionalProperties: false,
    },
    async execute(args) {
      const dir = safePath(typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.');
      const entries = await readdir(dir, { withFileTypes: true });
      return (
        entries
          .filter((e) => !BLOCKED_DIRS.has(e.name) && e.name !== '.DS_Store' && !e.name.startsWith('.env'))
          .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
          .slice(0, 60)
          .map((e) => `${e.isDirectory() ? '[dir] ' : '[file] '}${e.name}`)
          .join('\n') || '（空目录）'
      );
    },
  },
  {
    name: 'read_workspace_file',
    description: '读取项目工作区内的文本文件（只读，严禁读取 .env）',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对项目根目录的文件路径' } },
      required: ['path'],
      additionalProperties: false,
    },
    async execute(args) {
      if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('缺少 path 参数');
      const text = await readFile(safePath(args.path.trim()), 'utf8');
      return text.length > 8000 ? `${text.slice(0, 8000)}\n\n...（已截断，共 ${text.length} 字符）` : text;
    },
  },
];

export const toolMap = new Map(tools.map((t) => [t.name, t]));
