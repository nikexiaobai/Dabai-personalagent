import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { SandboxExecResult } from '@dabai/shared';
import { normalizeSandboxPath, type SandboxProvider } from '../sandbox.ts';

const execFileAsync = promisify(execFile);
const CONTAINER_PREFIX = 'dabai-sbx-';
const WRITE_TIMEOUT_MS = 10_000;
const MAX_STDERR_BYTES = 4096;

function safeContainerId(id: string): string {
  if (!/^dabai-sbx-[a-z0-9-]+$/.test(id)) {
    throw new Error(`非法本地沙箱标识：${id}`);
  }
  return id;
}

function validateDockerImage(rawImage: string): string {
  const clean = rawImage.trim();
  if (!clean || clean.startsWith('-') || /[\r\n\0]/.test(clean)) {
    throw new Error(`非法的 Docker 沙箱镜像名：${rawImage}`);
  }
  return clean;
}

/**
 * 本地免费 Docker 隔离沙箱（零密钥、断网、只读根文件系统、降权无特权、CPU/内存/PID 限额）
 */
export function createDockerSandboxProvider(image = 'python:3.12-alpine'): SandboxProvider {
  const safeImage = validateDockerImage(image);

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
          '--init',
          '--name',
          cid,
          '--label',
          'dabai.sandbox=true',
          '--network=none',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,nodev,size=64m',
          '--tmpfs',
          '/workspace:rw,nosuid,nodev,size=128m',
          '--workdir',
          '/workspace',
          '--memory=256m',
          '--cpus=1',
          '--pids-limit=64',
          '--',
          safeImage,
          'sh',
          '-c',
          'while :; do sleep 3600; done',
        ],
        { timeout: 30_000 },
      );
      return cid;
    },

    async exec(sandboxId: string, command: string, timeoutMs = 20_000): Promise<SandboxExecResult> {
      const cid = safeContainerId(sandboxId);
      const t0 = Date.now();
      const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
      try {
        const { stdout, stderr } = await execFileAsync(
          'docker',
          ['exec', '-w', '/workspace', cid, 'timeout', String(timeoutSec), 'sh', '-lc', command],
          { timeout: timeoutMs + 3_000, maxBuffer: 512 * 1024 },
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
        const e = err as {
          code?: number | string;
          killed?: boolean;
          stdout?: string;
          stderr?: string;
          message?: string;
        };
        const exitCode = typeof e.code === 'number' ? e.code : 1;
        const timedOut = Boolean(e.killed || exitCode === 124 || exitCode === 143);
        const rawStderr = (e.stderr || '').trim();
        const errNotice = timedOut
          ? `${rawStderr ? `${rawStderr}\n` : ''}[沙箱命令执行超时（>${timeoutSec}s），已自动终止容器内子进程]`
          : rawStderr || e.message || '执行失败';
        return {
          sandboxId: cid,
          provider: 'docker',
          exitCode,
          stdout: (e.stdout || '').slice(0, 6000),
          stderr: errNotice.slice(0, 2000),
          durationMs: Date.now() - t0,
        };
      }
    },

    async writeFile(sandboxId: string, sandboxPath: string, content: string): Promise<string> {
      const cid = safeContainerId(sandboxId);
      const target = normalizeSandboxPath(sandboxPath);
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };

        const child = spawn(
          'docker',
          ['exec', '-i', cid, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', '--', target],
          { stdio: ['pipe', 'ignore', 'pipe'] },
        );

        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish(new Error(`写入沙箱文件超时（>${WRITE_TIMEOUT_MS}ms）`));
        }, WRITE_TIMEOUT_MS);
        timer.unref?.();

        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderr.length < MAX_STDERR_BYTES) {
            stderr += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES - stderr.length);
          }
        });
        // 防止容器提前退出导致 stdin 写入触发未捕获 EPIPE 击穿主进程
        child.stdin?.on('error', () => {});
        child.on('error', (err) => finish(err));
        child.on('close', (code) => {
          if (code === 0) finish();
          else finish(new Error(stderr.trim() || `写入沙箱文件失败 (exit ${code ?? 'unknown'})`));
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
      if (!sandboxId || !sandboxId.startsWith(CONTAINER_PREFIX)) return;
      const cid = safeContainerId(sandboxId);
      await execFileAsync('docker', ['pause', cid], { timeout: 5_000 }).catch(() => {});
    },

    async destroy(sandboxId: string): Promise<void> {
      if (!sandboxId || !sandboxId.startsWith(CONTAINER_PREFIX)) return;
      const cid = safeContainerId(sandboxId);
      await execFileAsync('docker', ['rm', '-f', cid], { timeout: 5_000 }).catch(() => {});
    },
  };
}
