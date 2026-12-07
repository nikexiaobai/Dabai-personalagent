import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { normalizeSandboxPath } from '@dabai/runner';
import { sessionStore } from '../../storage/sessionStore.ts';
import { safeWorkspacePath } from '../guards/workspace.ts';
import { getSandboxProvider } from '../providers/sandbox.ts';
import type { AgentTool } from '../types.ts';

const MAX_UPLOAD_BYTES = 200_000;
const MAX_READ_CHARS = 8_000;

async function ensureSessionSandbox(sessionId: string) {
  const provider = getSandboxProvider();
  if (!provider) throw new Error('当前已关闭沙箱（SANDBOX_PROVIDER=off）');
  const existingId = sessionStore.getSandboxId(sessionId);
  const sandboxId = await provider.ensure(existingId);
  if (sandboxId !== existingId) {
    sessionStore.setSandboxId(sessionId, sandboxId);
  }
  return { provider, sandboxId };
}

export const sandboxExecTool: AgentTool = {
  name: 'sandbox_exec',
  title: '云沙箱代码',
  category: 'sandbox',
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

    const { provider, sandboxId } = await ensureSessionSandbox(ctx.sessionId);
    const res = await provider.exec(sandboxId, command);
    return [
      `[${res.provider} sandbox=${res.sandboxId} exit=${res.exitCode} ${res.durationMs}ms]`,
      res.stdout ? `STDOUT:\n${res.stdout}` : '',
      res.stderr ? `STDERR:\n${res.stderr}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  },
};

export const sandboxUploadFileTool: AgentTool = {
  name: 'sandbox_upload_file',
  title: '上传文件到沙箱',
  category: 'sandbox',
  riskTier: 'L1',
  description: '将项目工作区内受安全守卫放行的文本文件复制到当前会话的隔离沙箱 /workspace 中供分析或运行',
  parameters: {
    type: 'object',
    properties: {
      workspacePath: { type: 'string', description: '相对项目根目录的源文件路径（严禁 .env / .db / 越界路径）' },
      sandboxPath: { type: 'string', description: '可选：沙箱 /workspace 内的目标路径，默认沿用原文件名' },
    },
    required: ['workspacePath'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const workspacePath = typeof args.workspacePath === 'string' ? args.workspacePath.trim() : '';
    if (!workspacePath) throw new Error('缺少 workspacePath 参数');

    const safeSrc = safeWorkspacePath(workspacePath);
    const content = await readFile(safeSrc, 'utf8');
    if (content.length > MAX_UPLOAD_BYTES) {
      throw new Error(`文件过大（${content.length} 字符），单次上传上限 ${MAX_UPLOAD_BYTES} 字符`);
    }

    const destRaw =
      typeof args.sandboxPath === 'string' && args.sandboxPath.trim()
        ? args.sandboxPath.trim()
        : basename(safeSrc);
    const dest = normalizeSandboxPath(destRaw);

    const { provider, sandboxId } = await ensureSessionSandbox(ctx.sessionId);
    const written = await provider.writeFile(sandboxId, dest, content);
    return `已将工作区文件 ${workspacePath}（${content.length} 字符）安全传入沙箱 ${written} [${provider.name} sandbox=${sandboxId}]`;
  },
};

export const sandboxReadFileTool: AgentTool = {
  name: 'sandbox_read_file',
  title: '读取沙箱文件',
  category: 'sandbox',
  riskTier: 'L0',
  description: '读取当前会话隔离沙箱 /workspace 内生成的文本、脚本或数据文件内容',
  parameters: {
    type: 'object',
    properties: {
      sandboxPath: { type: 'string', description: '沙箱 /workspace 内的文件路径，如 result.csv 或 /workspace/out.txt' },
    },
    required: ['sandboxPath'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const sandboxPath = typeof args.sandboxPath === 'string' ? args.sandboxPath.trim() : '';
    if (!sandboxPath) throw new Error('缺少 sandboxPath 参数');

    const target = normalizeSandboxPath(sandboxPath);
    const { provider, sandboxId } = await ensureSessionSandbox(ctx.sessionId);
    const content = await provider.readFile(sandboxId, target);
    return content.length > MAX_READ_CHARS
      ? `${content.slice(0, MAX_READ_CHARS)}\n\n...（沙箱文件内容已截断，共 ${content.length} 字符）`
      : content;
  },
};

export const sandboxTools: AgentTool[] = [sandboxExecTool, sandboxUploadFileTool, sandboxReadFileTool];
