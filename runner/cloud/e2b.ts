import type { SandboxExecResult } from '@dabai/shared';
import { Sandbox } from 'e2b';
import { normalizeSandboxPath, type SandboxProvider } from '../sandbox.ts';

/**
 * E2B Firecracker microVM 云沙箱
 * 安全红线：apiKey 仅用于向 E2B 控制面申请/连接沙箱，严禁注入微虚拟机内部 envs（envs 强制为空）
 */
export function createE2BSandboxProvider(apiKey: string): SandboxProvider {
  if (!apiKey) {
    throw new Error('未配置 E2B_API_KEY，请在 brain/.env 中配置或切换 SANDBOX_PROVIDER=docker');
  }

  const getInstance = async (sandboxId: string) => Sandbox.connect(sandboxId, { apiKey });

  return {
    name: 'e2b',

    async ensure(existingId?: string | null): Promise<string> {
      if (existingId && !existingId.startsWith('dabai-sbx-')) {
        try {
          const sbx = await getInstance(existingId);
          if (await sbx.isRunning()) {
            await sbx.setTimeout(300_000);
            return sbx.sandboxId;
          }
        } catch {
          // 旧沙箱已回收，重新创建
        }
      }

      const sbx = await Sandbox.create({
        apiKey,
        envs: {},
        timeoutMs: 300_000,
      });
      return sbx.sandboxId;
    },

    async exec(sandboxId: string, command: string, timeoutMs = 25_000): Promise<SandboxExecResult> {
      const t0 = Date.now();
      const sbx = await getInstance(sandboxId);
      try {
        const res = await sbx.commands.run(command, { timeoutMs });
        return {
          sandboxId: sbx.sandboxId,
          provider: 'e2b',
          exitCode: res.exitCode,
          stdout: (res.stdout || '').slice(0, 6000),
          stderr: (res.stderr || '').slice(0, 2000),
          durationMs: Date.now() - t0,
        };
      } catch (err) {
        const e = err as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
        return {
          sandboxId: sbx.sandboxId,
          provider: 'e2b',
          exitCode: typeof e.exitCode === 'number' ? e.exitCode : 1,
          stdout: (e.stdout || '').slice(0, 6000),
          stderr: (e.stderr || e.message || '云沙箱执行失败').slice(0, 2000),
          durationMs: Date.now() - t0,
        };
      }
    },

    async writeFile(sandboxId: string, sandboxPath: string, content: string): Promise<string> {
      const target = normalizeSandboxPath(sandboxPath);
      const sbx = await getInstance(sandboxId);
      await sbx.files.write(target, content);
      return target;
    },

    async readFile(sandboxId: string, sandboxPath: string): Promise<string> {
      const target = normalizeSandboxPath(sandboxPath);
      const sbx = await getInstance(sandboxId);
      return sbx.files.read(target);
    },

    async pause(sandboxId: string): Promise<void> {
      // E2B 1.x 默认通过 timeout 自动回收；保持会话宽限期或等待上层销毁
      try {
        const sbx = await getInstance(sandboxId);
        await sbx.setTimeout(120_000);
      } catch {
        // ignore
      }
    },

    async destroy(sandboxId: string): Promise<void> {
      await Sandbox.kill(sandboxId, { apiKey }).catch(() => {});
    },
  };
}
