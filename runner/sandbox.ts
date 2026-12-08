import { posix } from 'node:path';
import type { SandboxExecResult } from '@dabai/shared';

export const SANDBOX_WORKSPACE = '/workspace';

/**
 * 将沙箱相对/绝对路径严格规范化到 /workspace 内，杜绝 .. 越界、目录尾斜杠绕过与空字节注入
 */
export function normalizeSandboxPath(inputPath: string): string {
  if (inputPath.includes('\0')) throw new Error('沙箱文件路径包含非法空字节');
  const raw = inputPath.trim().replace(/\\/g, '/');
  if (!raw) throw new Error('沙箱文件路径不能为空');
  if (raw.endsWith('/')) {
    throw new Error('沙箱路径必须指向具体文件，不能以 / 结尾');
  }
  const normalized = raw.startsWith('/') ? posix.normalize(raw) : posix.normalize(`${SANDBOX_WORKSPACE}/${raw}`);
  const candidate = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  if (candidate === SANDBOX_WORKSPACE || !candidate.startsWith(`${SANDBOX_WORKSPACE}/`)) {
    throw new Error(`沙箱路径越界：仅允许读写 ${SANDBOX_WORKSPACE}/ 下的文件`);
  }
  return candidate;
}

export interface SandboxProvider {
  readonly name: 'e2b' | 'docker';
  ensure(existingId?: string | null): Promise<string>;
  exec(sandboxId: string, command: string, timeoutMs?: number): Promise<SandboxExecResult>;
  writeFile(sandboxId: string, sandboxPath: string, content: string): Promise<string>;
  readFile(sandboxId: string, sandboxPath: string): Promise<string>;
  pause(sandboxId: string): Promise<void>;
  destroy(sandboxId: string): Promise<void>;
}
