import { randomUUID } from 'node:crypto';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { ensureDataDirectory, hasDataFile, readDataFile } from '../config/data-path.js';
import type { AppConfig } from '../config/env.js';
import type { SkillSummary } from '../types/index.js';

async function readSkill(config: AppConfig, folder: string): Promise<SkillSummary | null> {
  const file = path.join(config.skillsDir, folder, 'SKILL.md');
  const raw = await readDataFile(file);
  const header = raw?.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!header) return null;

  const meta = parse(header, { maxAliasCount: 0, logLevel: 'error' });
  if (typeof meta?.name !== 'string' || typeof meta?.description !== 'string') return null;
  const name = meta.name.trim();
  const description = meta.description.trim().replace(/\s+/g, ' ');
  if (!name || !description) return null;
  return { name, description, path: path.posix.join('data', 'skills', folder, 'SKILL.md') };
}

export async function loadMemory(config: AppConfig): Promise<{ content: string; skills: SkillSummary[] }> {
  await ensureDataDirectory(config.dataDir);
  await ensureDataDirectory(config.skillsDir);
  const content = (await readDataFile(config.memoryFile)) ?? '';
  const entries = await readdir(config.skillsDir, { withFileTypes: true });
  const skills: SkillSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // 只返回简介。忽略尚未写完的技能和无效的 YAML。
    const skill = await readSkill(config, entry.name).catch(() => null);
    if (skill) skills.push(skill);
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { content, skills };
}

export async function saveMemory(config: AppConfig, content: string): Promise<void> {
  await ensureDataDirectory(config.dataDir);
  await hasDataFile(config.memoryFile);
  // 同目录原子替换，避免并发读取到只写了一半的 Markdown。
  const temp = config.memoryFile + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
    await rename(temp, config.memoryFile);
  } finally {
    await rm(temp, { force: true });
  }
}
