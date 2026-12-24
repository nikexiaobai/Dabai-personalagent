import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config/env.js';
import type {
  SseEvent,
  ToolExecutionResult,
  ToolSpec,
} from '../types/index.js';
import type { ConfirmGate } from './confirm.js';

const execFileAsync = promisify(execFile);

const MAX_READ_CHARS = 32_000;
const MAX_FETCH_CHARS = 16_000;
const MAX_BASH_CHARS = 16_000;

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'read_file',
    description:
      '读取工作区、data/MEMORY.md 或 data/skills/ 目录下的文件内容（只读，自动执行）。',
    tier: 'auto',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于 WORKSPACE_DIR 或项目根目录的文件路径',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description:
      '写入工作区文件或 data/MEMORY.md（写操作，需人工确认，禁止路径穿越）。',
    tier: 'confirm',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '目标文件路径（限定在 WORKSPACE_DIR 或 data/MEMORY.md）',
        },
        content: {
          type: 'string',
          description: '要写入的完整文本内容',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_bash',
    description:
      '在 WORKSPACE_DIR 内执行本地 Shell / Node / Python 命令（高风险，需人工确认）。',
    tier: 'confirm',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: '待执行的 Shell 命令',
        },
        cwd: {
          type: 'string',
          description: '可选子目录（须位于 WORKSPACE_DIR 内）',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'web_fetch',
    description: '抓取指定 HTTP(S) 网页的纯文本内容用于查资料（只读，自动执行）。',
    tier: 'auto',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '完整的 http:// 或 https:// 网页地址',
        },
      },
      required: ['url'],
    },
  },
];

function isWithinDir(target: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return (
    rel === '' ||
    (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
  );
}

function resolveCandidatePath(rawPath: string, config: AppConfig): string {
  if (path.isAbsolute(rawPath)) return path.resolve(rawPath);
  const normalized = rawPath.replace(/\\/g, '/');
  if (normalized === 'data/MEMORY.md' || normalized.startsWith('data/skills/')) {
    return path.resolve(config.repoRoot, normalized);
  }
  return path.resolve(config.workspaceDir, rawPath);
}

function assertReadable(target: string, config: AppConfig): void {
  const allowed =
    isWithinDir(target, config.workspaceDir) ||
    isWithinDir(target, config.skillsDir) ||
    path.resolve(target) === path.resolve(config.memoryFile);
  if (!allowed) {
    throw new Error(`路径越界，禁止读取允许目录外文件: ${target}`);
  }
}

function assertWritable(target: string, config: AppConfig): void {
  const allowed =
    isWithinDir(target, config.workspaceDir) ||
    path.resolve(target) === path.resolve(config.memoryFile);
  if (!allowed) {
    throw new Error(`路径越界，禁止写入允许目录外文件: ${target}`);
  }
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n... [truncated ${text.length - limit} chars]`;
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class ToolRegistry {
  constructor(
    private readonly config: AppConfig,
    private readonly confirmGate: ConfirmGate,
  ) {}

  getSpecs(): ToolSpec[] {
    return TOOL_SPECS;
  }

  async execute(params: {
    callId: string;
    name: string;
    args: Record<string, unknown>;
    onEvent: (event: SseEvent) => Promise<void>;
    signal?: AbortSignal;
  }): Promise<ToolExecutionResult> {
    const spec = TOOL_SPECS.find((item) => item.name === params.name);
    if (!spec) {
      return { ok: false, output: `未知工具: ${params.name}` };
    }

    if (spec.tier === 'confirm') {
      const { id, decision } = this.confirmGate.request(
        this.config.confirmTimeoutMs,
      );
      const onAbort = () => this.confirmGate.cancel(id);
      params.signal?.addEventListener('abort', onAbort, { once: true });

      await params.onEvent({
        type: 'confirm_request',
        data: {
          id,
          callId: params.callId,
          tool: params.name,
          args: params.args,
          timeoutMs: this.config.confirmTimeoutMs,
        },
      });

      const approved = await decision;
      params.signal?.removeEventListener('abort', onAbort);

      if (!approved) {
        return {
          ok: false,
          output: '用户拒绝了本次工具执行（或等待确认超时自动拒绝）。',
        };
      }
    }

    try {
      switch (params.name) {
        case 'read_file':
          return await this.runReadFile(params.args);
        case 'write_file':
          return await this.runWriteFile(params.args);
        case 'run_bash':
          return await this.runBash(params.args);
        case 'web_fetch':
          return await this.runWebFetch(params.args);
        default:
          return { ok: false, output: `未实现工具: ${params.name}` };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, output: `工具执行失败: ${message}` };
    }
  }

  private async runReadFile(
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    if (!rawPath) return { ok: false, output: '缺少参数 path' };
    const target = resolveCandidatePath(rawPath, this.config);
    assertReadable(target, this.config);
    const content = await readFile(target, 'utf-8');
    return { ok: true, output: truncateText(content, MAX_READ_CHARS) };
  }

  private async runWriteFile(
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : null;
    if (!rawPath || content === null) {
      return { ok: false, output: '缺少参数 path 或 content' };
    }
    const target = resolveCandidatePath(rawPath, this.config);
    assertWritable(target, this.config);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf-8');
    return {
      ok: true,
      output: `已写入 ${path.relative(this.config.repoRoot, target)}（${content.length} 字符）`,
    };
  }

  private async runBash(
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) return { ok: false, output: '缺少参数 command' };

    const cwdRaw = typeof args.cwd === 'string' ? args.cwd.trim() : '';
    const cwd = cwdRaw
      ? path.resolve(this.config.workspaceDir, cwdRaw)
      : this.config.workspaceDir;

    if (!isWithinDir(cwd, this.config.workspaceDir)) {
      throw new Error(`cwd 越界，必须位于 WORKSPACE_DIR 内: ${cwd}`);
    }

    const { stdout, stderr } = await execFileAsync('/bin/sh', ['-c', command], {
      cwd,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
    return {
      ok: true,
      output: truncateText(combined || '(命令执行成功，无输出)', MAX_BASH_CHARS),
    };
  }

  private async runWebFetch(
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    const urlStr = typeof args.url === 'string' ? args.url.trim() : '';
    if (!urlStr) return { ok: false, output: '缺少参数 url' };
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, output: '仅支持 http:// 或 https:// 协议' };
    }

    const res = await fetch(parsed, {
      signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': 'Dabai-V0-Agent/0.1' },
    });
    if (!res.ok) {
      return { ok: false, output: `抓取失败，HTTP ${res.status}` };
    }
    const contentType = res.headers.get('content-type') ?? '';
    const raw = await res.text();
    const cleaned = contentType.includes('html') ? htmlToPlainText(raw) : raw;
    return { ok: true, output: truncateText(cleaned, MAX_FETCH_CHARS) };
  }
}
