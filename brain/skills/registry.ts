import { readdir, readFile } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';
import { createSandboxProvider, type SandboxProvider } from '@dabai/runner';
import type { RiskTier } from '@dabai/shared';
import { readMemory, searchMemory } from '../memory/store.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { getSandboxVaultConfig } from '../vault/secrets.ts';

export interface ToolContext {
  sessionId: string;
}

export interface AgentTool {
  name: string;
  riskTier: RiskTier;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

const ROOT = resolve(import.meta.dirname, '..', '..');
const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.pnpm-store']);

let cachedSandboxProvider: SandboxProvider | null | undefined;
export function getSandboxProvider(): SandboxProvider | null {
  if (cachedSandboxProvider === undefined) {
    cachedSandboxProvider = createSandboxProvider(getSandboxVaultConfig());
  }
  return cachedSandboxProvider;
}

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
    riskTier: 'L0',
    description: '获取当前日期与时间',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      return new Date().toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
        dateStyle: 'full',
        timeStyle: 'medium',
      });
    },
  },
  {
    name: 'list_workspace_files',
    riskTier: 'L0',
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
    riskTier: 'L0',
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
  {
    name: 'memory_search',
    riskTier: 'L0',
    description: '检索个人偏好、项目经验与短期意图记忆（OpenViking + SQLite FTS5）',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: '检索关键词' } },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args) {
      const q = typeof args.query === 'string' ? args.query.trim() : '';
      if (!q) return '请提供非空检索关键词';
      const hits = searchMemory(q);
      if (hits.length === 0) return `未检索到与“${q}”相关的记忆条目。`;
      return hits.map((m) => `- [${m.tier}/${m.scene}] ${m.uri} (v${m.version}): ${m.summary}`).join('\n');
    },
  },
  {
    name: 'memory_read',
    riskTier: 'L0',
    description: '按 URI 按需下钻读取某条 L1/L2 记忆的完整 Markdown 内容',
    parameters: {
      type: 'object',
      properties: {
        uri: { type: 'string', description: '记忆 URI，如 dabai://projects/dabai/lessons' },
      },
      required: ['uri'],
      additionalProperties: false,
    },
    async execute(args) {
      const uri = typeof args.uri === 'string' ? args.uri.trim() : '';
      if (!uri) throw new Error('缺少记忆 uri 参数');
      const { meta, content } = readMemory(uri);
      return meta ? `[${uri} · v${meta.version} · ${meta.scene}]\n\n${content}` : content;
    },
  },
  {
    name: 'sandbox_exec',
    riskTier: 'L2',
    description: '在零密钥隔离沙箱（E2B 云沙箱或本地 Docker 容器）中安全执行 Shell/Python 命令与代码验证',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要在沙箱 /workspace 内执行的命令，如 python3 -c "print(1+1)"' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      if (!command) throw new Error('缺少 command 参数');

      const provider = getSandboxProvider();
      if (!provider) throw new Error('当前已关闭沙箱（SANDBOX_PROVIDER=off）');

      const existingId = sessionStore.getSandboxId(ctx.sessionId);
      const sandboxId = await provider.ensure(existingId);
      if (sandboxId !== existingId) {
        sessionStore.setSandboxId(ctx.sessionId, sandboxId);
      }

      const res = await provider.exec(sandboxId, command);
      return [
        `[${res.provider} sandbox=${res.sandboxId} exit=${res.exitCode} ${res.durationMs}ms]`,
        res.stdout ? `STDOUT:\n${res.stdout}` : '',
        res.stderr ? `STDERR:\n${res.stderr}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    },
  },
];

export const toolMap = new Map(tools.map((t) => [t.name, t]));
