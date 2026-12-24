import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SkillSummary } from '../types/index.js';

function parseSkillFrontmatter(
  raw: string,
  fallbackName: string,
): { name: string; description: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let name = fallbackName;
  let description = '未提供技能简介';

  if (match?.[1]) {
    for (const line of match[1].split(/\r?\n/)) {
      const nameMatch = line.match(/^name:\s*(.+)$/);
      if (nameMatch?.[1]) name = nameMatch[1].trim().replace(/^["']|["']$/g, '');
      const descMatch = line.match(/^description:\s*(.+)$/);
      if (descMatch?.[1]) {
        description = descMatch[1].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  return { name, description };
}

export class MemoryLoader {
  constructor(
    private readonly memoryFile: string,
    private readonly skillsDir: string,
    private readonly repoRoot: string,
  ) {}

  async readMemory(): Promise<string> {
    try {
      return await readFile(this.memoryFile, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw err;
    }
  }

  async writeMemory(content: string): Promise<void> {
    await mkdir(path.dirname(this.memoryFile), { recursive: true });
    await writeFile(this.memoryFile, content, 'utf-8');
  }

  async listSkills(): Promise<SkillSummary[]> {
    try {
      const entries = await readdir(this.skillsDir, { withFileTypes: true });
      const skills: SkillSummary[] = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillPath = path.join(this.skillsDir, entry.name, 'SKILL.md');
        try {
          const raw = await readFile(skillPath, 'utf-8');
          const { name, description } = parseSkillFrontmatter(raw, entry.name);
          skills.push({
            name,
            description,
            path: path.relative(this.repoRoot, skillPath),
          });
        } catch {
          // Skip subdirectories without SKILL.md
        }
      }

      return skills.sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }
}
