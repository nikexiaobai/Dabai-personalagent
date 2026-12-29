import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config/env.js';
import { OUTPUT_LIMIT, ToolOutput } from './output.js';

const protectedNames = new Set([
  '.git', '.git-credentials', '.gitconfig', '.ssh', '.gnupg', '.aws', '.kube', '.docker',
  '.npmrc', '.netrc', '.pypirc', '.secret', '.secrets', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
]);

function sensitive(part: string): boolean {
  const name = part.normalize('NFKC').toLowerCase();
  return name.startsWith('.env') || protectedNames.has(name) || /\.(pem|key|p12|pfx)$/.test(name);
}

function contains(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export async function checkedPath(
  config: AppConfig,
  input: string,
  mode: 'read' | 'write' | 'cwd',
): Promise<string> {
  if (input.includes('\0') || input.split(path.sep).includes('..')) throw new Error('不允许路径穿越');

  // 记忆和技能路径相对项目根目录，普通路径相对工作区。
  const fromRepo = path.resolve(config.repoRoot, input);
  const isMemory = fromRepo === config.memoryFile;
  const isSkill = contains(config.skillsDir, fromRepo);
  const root = isMemory || isSkill ? config.repoRoot : config.workspaceDir;
  const file = path.resolve(root, input);
  const parts = path.relative(root, file).split(path.sep).filter(Boolean);
  if (!contains(root, file) || parts.some(sensitive)) {
    throw new Error('路径越界或涉及敏感文件');
  }
  // 即使工作区包含项目本身，也要保护会话日志并限制技能目录只读。
  if (contains(config.dataDir.toLowerCase(), file.toLowerCase()) &&
      !(isMemory && mode !== 'cwd') && !(isSkill && mode === 'read')) {
    throw new Error('不允许访问此数据路径');
  }

  // 逐层检查，不让递归创建目录的操作跟随符号链接。
  let current = root;
  if (!(await lstat(current)).isDirectory()) throw new Error('根目录无效');
  for (const part of parts) {
    current = path.join(current, part);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && mode === 'write') return undefined;
      throw error;
    });
    if (current !== file || mode === 'cwd') {
      if (!info) await mkdir(current, { mode: 0o700 });
      else if (!info.isDirectory()) throw new Error('目录无效或包含符号链接');
    } else if (info && (!info.isFile() || info.nlink !== 1)) {
      throw new Error('仅支持普通文件，不允许链接');
    }
  }
  if (!parts.length && mode !== 'cwd') throw new Error('路径指向目录');
  return file;
}

export async function readText(file: string): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error('仅支持普通文件，不允许链接');
    const body = new ToolOutput();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(OUTPUT_LIMIT + 1));
    body.append(buffer.subarray(0, bytesRead));
    return body.text();
  } finally {
    await handle.close();
  }
}

export async function writeText(file: string, content: string, signal: AbortSignal): Promise<void> {
  const temp = path.join(path.dirname(file), '.' + randomUUID());
  try {
    await writeFile(temp, content, { flag: 'wx', mode: 0o600, signal });
    signal.throwIfAborted();
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
