import { sessionStore } from '../../storage/sessionStore.ts';
import { getSandboxProvider } from '../providers/sandbox.ts';
import type { AgentTool } from '../types.ts';

export const sandboxExecTool: AgentTool = {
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
};

export const sandboxTools: AgentTool[] = [sandboxExecTool];
