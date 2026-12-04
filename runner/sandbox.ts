import type { SandboxExecResult } from '@dabai/shared';

export interface SandboxProvider {
  readonly name: 'e2b' | 'docker';
  ensure(existingId?: string | null): Promise<string>;
  exec(sandboxId: string, command: string, timeoutMs?: number): Promise<SandboxExecResult>;
  pause(sandboxId: string): Promise<void>;
  destroy(sandboxId: string): Promise<void>;
}
