import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { SandboxExecResult } from '@dabai/shared';
import { normalizeSandboxPath, type SandboxProvider } from '../sandbox.ts';

const execFileAsync = promisify(execFile);
const CONTAINER_PREFIX = 'dabai-sbx-';

function safeContainerId(id: string): string {
  if (!/^dabai-sbx-[a-z0-9-]+$/.test(id)) {
    throw new Error(`非法本地沙箱标识：${id}`);
  }
  return id;
}

/**
 * 本地免费 Docker 隔离沙箱（零密钥、断网、只读根文件系统、CPU/内存限额）
 */
export function createDockerSandboxProvider(image = 'python:3.12-alpine'): SandboxProvider {
  return {
    name: 'docker',

    async ensure(existingId?: string | null): Promise<string> {
      if (existingId && existingId.startsWith(CONTAINER_PREFIX)) {
        const cid = safeContainerId(existingId);
        try {
          const { stdout } = await execFileAsync('docker', ['inspect', '-f', '{{.State.Status}}', cid], {
            timeout: 5_000,
          });
          const status = stdout.trim();
          if (status === 'paused') {
            await execFileAsync('docker', ['unpause', cid], { timeout: 5_000 });
            return cid;
          }
          if (status === 'running') return cid;
          if (status === 'exited' || status === 'created') {
            await execFileAsync('docker', ['start', cid], { timeout: 5_000 });
            return cid;
          }
        } catch {
          // 容器已不存在，重新创建
        }
      }

      const cid = `${CONTAINER_PREFIX}${randomUUID().slice(0, 8)}`;
      await execFileAsync(
        'docker',
        [
          'run',
          '-d',
          '--name',
          cid,
          '--network=none',
          '--read-only',
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,size=64m',
          '--tmpfs',
          '/workspace:rw,nosuid,size=128m',
          '--workdir',
          '/workspace',
          '--memory=256m',
          '--cpus=1',
          '--pids-limit=64',
          image,
          'sleep',
          '3600',
        ],
        { timeout: 30_000 },
      );
      return cid;
    },

    async exec(sandboxId: string, command: string, timeoutMs = 20_000): Promise<SandboxExecResult> {
      const cid = safeContainerId(sandboxId);
      const t0 = Date.now();
      try {
        const { stdout, stderr } = await execFileAsync(
          'docker',
          ['exec', '-w', '/workspace', cid, 'sh', '-lc', command],
          { timeout: timeoutMs, maxBuffer: 512 * 1024 },
        );
        return {
          sandboxId: cid,
          provider: 'docker',
          exitCode: 0,
          stdout: stdout.slice(0, 6000),
          stderr: stderr.slice(0, 2000),
          durationMs: Date.now() - t0,
        };
      } catch (err) {
        const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        return {
          sandboxId: cid,
          provider: 'docker',
          exitCode: typeof e.code === 'number' ? e.code : 1,
          stdout: (e.stdout || '').slice(0, 6000),
          stderr: (e.stderr || e.message || '执行失败').slice(0, 2000),
          durationMs: Date.now() - t0,
        };
      }
    },

    async writeFile(sandboxId: string, sandboxPath: string, content: string): Promise<string> {
      const cid = safeContainerId(sandboxId);
      const target = normalizeSandboxPath(sandboxPath);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'docker',
          ['exec', '-i', cid, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', '--', target],
          { stdio: ['pipe', 'ignore', 'pipe'] },
        );
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `写入沙箱文件失败 (exit ${code})`));
        });
        child.stdin?.end(content, 'utf8');
      });
      return target;
    },

    async readFile(sandboxId: string, sandboxPath: string): Promise<string> {
      const cid = safeContainerId(sandboxId);
      const target = normalizeSandboxPath(sandboxPath);
      const { stdout } = await execFileAsync('docker', ['exec', cid, 'cat', '--', target], {
        timeout: 10_000,
        maxBuffer: 512 * 1024,
      });
      return stdout;
    },

    async pause(sandboxId: string): Promise<void> {
      const cid = safeContainerId(sandboxId);
      await execFileAsync('docker', ['pause', cid], { timeout: 5_000 }).catch(() => {});
    },

    async destroy(sandboxId: string): Promise<void> {
      const cid = safeContainerId(sandboxId);
      await execFileAsync('docker', ['rm', '-f', cid], { timeout: 5_000 }).catch(() => {});
    },
  };
}
