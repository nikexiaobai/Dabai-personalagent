import { readdir, readFile } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';
import type { ToolRiskTier } from '@dabai/shared';

export interface AgentTool {
  name: string;
  description: string;
  riskTier: ToolRiskTier;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;
}

const WORKSPACE_ROOT = resolve(import.meta.dirname, '..', '..');
const FORBIDDEN_SEGMENTS = new Set(['.git', 'node_modules', '.pnpm-store']);

function resolveSafeWorkspacePath(inputPath = '.'): string {
  const target = resolve(WORKSPACE_ROOT, inputPath);
  const rel = relative(WORKSPACE_ROOT, target);

  if (rel.startsWith('..') || resolve(WORKSPACE_ROOT, rel) !== target) {
    throw new Error('路径越界：仅允许访问当前项目工作区内的文件');
  }

  const segments = rel.split(/[\\/]/).filter(Boolean);
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg)) {
      throw new Error(`禁止访问受保护目录：${seg}`);
    }
  }

  const name = basename(target).toLowerCase();
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) {
    throw new Error('安全策略拦截：禁止工具读取 .env 密钥文件');
  }
  if (name.endsWith('.db') || name.endsWith('.sqlite')) {
    throw new Error('安全策略拦截：禁止工具直接读取 SQLite 数据库文件');
  }

  return target;
}

const BUILTIN_TOOLS: AgentTool[] = [
  {
    name: 'get_current_time',
    description: '获取当前本机日期和时间（含时区与星期）',
    riskTier: 'L0',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    async execute() {
      const now = new Date();
      const cn = now.toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
        weekday: 'long',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      return `当前时间：${cn} (ISO: ${now.toISOString()})`;
    },
  },
  {
    name: 'list_workspace_files',
    description: '列出当前 Dabai 项目工作区指定相对路径下的文件和子目录（只读）',
    riskTier: 'L0',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于项目根目录的路径，默认为 "."',
        },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const relInput = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
      const target = resolveSafeWorkspacePath(relInput);
      const entries = await readdir(target, { withFileTypes: true });
      const visible = entries
        .filter((e) => !FORBIDDEN_SEGMENTS.has(e.name) && e.name !== '.DS_Store')
        .filter((e) => !(e.name === '.env' || (e.name.startsWith('.env.') && e.name !== '.env.example')))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, 60)
        .map((e) => `${e.isDirectory() ? '[dir] ' : '[file] '}${e.name}`);

      return visible.length > 0 ? visible.join('\n') : '（空目录）';
    },
  },
  {
    name: 'read_workspace_file',
    description: '读取当前项目工作区内的只读文本文件内容（严禁读取 .env 密钥文件）',
    riskTier: 'L0',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于项目根目录的文件路径，例如 "docs/SPEC.md" 或 "shared/agent.ts"',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async execute(args) {
      if (typeof args.path !== 'string' || !args.path.trim()) {
        throw new Error('缺少有效的 path 参数');
      }
      const target = resolveSafeWorkspacePath(args.path.trim());
      const content = await readFile(target, 'utf8');
      const MAX_CHARS = 8000;
      if (content.length > MAX_CHARS) {
        return `${content.slice(0, MAX_CHARS)}\n\n...（文件较长，已截断，共 ${content.length} 字符）`;
      }
      return content;
    },
  },
];

export class SkillRegistry {
  private readonly tools = new Map<string, AgentTool>();

  constructor(initialTools: AgentTool[] = BUILTIN_TOOLS) {
    for (const tool of initialTools) {
      this.tools.set(tool.name, tool);
    }
  }

  list(): AgentTool[] {
    return [...this.tools.values()];
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  toOpenAITools() {
    return this.list().map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
}

export const skillRegistry = new SkillRegistry();
