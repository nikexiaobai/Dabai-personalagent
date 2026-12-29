import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ToolExecutionResult } from '../types/index.js';
import { ToolOutput } from './output.js';

export async function runBash(
  command: string,
  cwd: string,
  signal: AbortSignal,
): Promise<ToolExecutionResult> {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  stop.throwIfAborted();
  const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', command], {
    cwd,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin', LANG: 'en_US.UTF-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // 独立进程组，取消时可以同时终止管道中的各个进程。
  });
  const output = new ToolOutput();
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => output.append(chunk));
  }
  const killGroup = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // 进程组可能已经退出。
      child.kill('SIGKILL');
    }
    child.stdout.destroy();
    child.stderr.destroy();
  };
  stop.addEventListener('abort', killGroup, { once: true });
  try {
    const [code, reason] = await once(child, 'close');
    if (stop.aborted) throw new Error('命令执行超时');
    const prefix = code === 0 ? '' : '命令执行失败 (' + (code ?? reason) + ')\n';
    return { ok: code === 0, output: prefix + output.text() };
  } finally {
    stop.removeEventListener('abort', killGroup);
  }
}
