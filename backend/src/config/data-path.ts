import { constants } from 'node:fs';
import { lstat, mkdir, readFile } from 'node:fs/promises';

export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

// 逐层检查 data 和子目录，防止通过符号链接读写工作区之外的文件。
export async function ensureDataDirectory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) {
    throw new Error('数据目录不能是符号链接');
  }
}

export async function hasDataFile(file: string): Promise<boolean> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error('仅允许访问无链接的普通数据文件');
    }
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export async function readDataFile(file: string): Promise<string | null> {
  if (!(await hasDataFile(file))) return null;
  try {
    return await readFile(file, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}
