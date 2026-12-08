import type { SandboxExecResult } from '@dabai/shared';
import { Sandbox } from 'e2b';
import { normalizeSandboxPath, SANDBOX_WORKSPACE, type SandboxProvider } from '../sandbox.ts';

const MAX_READ_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * E2B Firecracker microVM 云沙箱
 * 安全红线：apiKey 仅用于向 E2B 控制面申请/连接沙箱，严禁注入微虚拟机内部 envs（envs 强制为空）
 */
export function createE2BSandboxProvider(apiKey: string): SandboxProvider {
  const requireKey = (): string => {
    if (!apiKey) {
      throw new Error('未配置 E2B_API_KEY，请在 brain/.env 中配置或切换 SANDBOX_PROVIDER=docker');
    }
    return apiKey;
  };

  const getInstance = async (sandboxId: string) =>
    Sandbox.connect(sandboxId, { apiKey: requireKey(), requestTimeoutMs: REQUEST_TIMEOUT_MS });

  const ensureWorkspaceDir = async (sbx: Sandbox): Promise<void> => {
    await sbx.commands
      .run(`mkdir -p ${SANDBOX_WORKSPACE} && chmod 0777 ${SANDBOX_WORKSPACE}`, {
        user: 'root',
        timeoutMs: 10_000,
      })
      .catch(() => {});
  };

  return {
    name: 'e2b',

    async ensure(existingId?: string | null): Promise<string> {
      const key = requireKey();
      if (existingId && !existingId.startsWith('dabai-sbx-')) {
        try {
          const sbx = await getInstance(existingId);
          if (await sbx.isRunning()) {
            await sbx.setTimeout(600_000);
            await ensureWorkspaceDir(sbx);
            return sbx.sandboxId;
          }
        } catch {
          // 旧沙箱已回收，重新创建
        }
      }

      const sbx = await Sandbox.create({
        apiKey: key,
        envs: {},
        secure: true,
        allowInternetAccess: false,
        timeoutMs: 600_000,
      });
      await ensureWorkspaceDir(sbx);
      return sbx.sandboxId;
    },

    async exec(sandboxId: string, command: string, timeoutMs = 25_000): Promise<SandboxExecResult> {
      const t0 = Date.now();
      const sbx = await getInstance(sandboxId);
      try {
        const res = await sbx.commands.run(command, { cwd: SANDBOX_WORKSPACE, timeoutMs });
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
      await sbx.files.write(target, content, { requestTimeoutMs: REQUEST_TIMEOUT_MS });
      return target;
    },

    async readFile(sandboxId: string, sandboxPath: string): Promise<string> {
      const target = normalizeSandboxPath(sandboxPath);
      const sbx = await getInstance(sandboxId);
      const info = await sbx.files.getInfo(target, { requestTimeoutMs: REQUEST_TIMEOUT_MS });
      if (typeof info.size === 'number' && info.size > MAX_READ_BYTES) {
        throw new Error(`沙箱文件过大（${info.size} 字节，读取上限 ${MAX_READ_BYTES} 字节）`);
      }
      return sbx.files.read(target, { requestTimeoutMs: REQUEST_TIMEOUT_MS });
    },

    async pause(sandboxId: string): Promise<void> {
      if (!apiKey || !sandboxId || sandboxId.startsWith('dabai-sbx-')) return;
      try {
        const sbx = await getInstance(sandboxId);
        await sbx.setTimeout(120_000);
      } catch {
        // ignore
      }
    },

    async destroy(sandboxId: string): Promise<void> {
      if (!apiKey || !sandboxId || sandboxId.startsWith('dabai-sbx-')) return;
      await Sandbox.kill(sandboxId, { apiKey, requestTimeoutMs: REQUEST_TIMEOUT_MS }).catch(() => {});
    },
  };
}
