import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { MemoryMeta, MemoryScene, MemoryTier } from '@dabai/shared';
import { sessionStore } from '../storage/sessionStore.ts';

const STORE_ROOT = resolve(process.env.DABAI_MEMORY_DIR?.trim() || join(import.meta.dirname, 'store'));

export function uriToFilePath(uri: string): string {
  const clean = uri.replace(/^dabai:\/\//, '').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\0')) {
    throw new Error(`非法记忆 URI：${uri}`);
  }
  const rel = clean.endsWith('.md') ? clean : `${clean}.md`;
  const target = resolve(STORE_ROOT, rel);
  const relFromRoot = relative(STORE_ROOT, target);
  if (!relFromRoot || relFromRoot.startsWith('..') || isAbsolute(relFromRoot) || resolve(STORE_ROOT, relFromRoot) !== target) {
    throw new Error(`记忆路径越界：${uri}`);
  }
  return target;
}

function atomicWriteFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, file);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

const DEFAULT_SEEDS: Array<{
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
}> = [
  {
    uri: 'dabai://profile/preferences',
    scene: 'profile',
    tier: 'L0',
    summary: '偏好 TypeScript 全栈、极简代码、见名知意目录；回复直白不啰嗦',
    body: [
      '# 个人偏好（Profile）',
      '- 技术栈偏好：TypeScript 全栈（React + Sass / Node + Hono + SQLite），包管理 pnpm。',
      '- 工程审美：讨厌过度抽象和冗长样板代码，推崇极简、见名知意。',
      '- 沟通风格：结论先行、直接给干货，用中文交流。',
    ].join('\n'),
  },
  {
    uri: 'dabai://projects/dabai/overview',
    scene: 'project',
    tier: 'L1',
    summary: 'Dabai Personal Agent 架构概览与 5 条核心红线',
    body: [
      '# Dabai 项目概览（L1）',
      '- 四层目录：`ui/web`（交互） / `brain`（大脑+密钥+SQLite） / `runner`（零密钥沙箱手脚） / `shared`（唯一跨端类型）。',
      '- 核心机制：Pi Agent Loop（Steer/Follow-up 双队列）+ Pi Durable（SQLite 检查点/幂等/单写者锁）+ OpenViking 分层记忆。',
      '- 安全红线：runner 严禁持有明文 API Key 或直连 SQLite。',
    ].join('\n'),
  },
  {
    uri: 'dabai://projects/dabai/lessons',
    scene: 'project',
    tier: 'L2',
    summary: 'Dabai 开发踩坑与可复用工程经验',
    body: [
      '# Dabai 工程经验（L2）',
      '- 跨端类型必须统一放进 `shared/`，绝不在 `ui/web` 和 `brain` 各复制一份。',
      '- SSE 事件流保持极简（`session` / `delta` / `error`），避免前端写几十行易漂移的 reducer。',
    ].join('\n'),
  },
  {
    uri: 'dabai://intentions/active',
    scene: 'intention',
    tier: 'L1',
    summary: '当前短期目标与待办（L7 带过期清理）',
    body: '# 当前短期意图与待办\n- 持续打磨 Dabai 的持久化、记忆与云沙箱闭环。\n',
  },
];

let bootstrapped = false;

export function ensureMemoryStore(): void {
  if (bootstrapped) return;
  bootstrapped = true;
  mkdirSync(STORE_ROOT, { recursive: true });

  const existingUris = new Set(sessionStore.listMemoryMeta().map((m) => m.uri));
  for (const seed of DEFAULT_SEEDS) {
    const file = uriToFilePath(seed.uri);
    const body = existsSync(file) ? readFileSync(file, 'utf8') : seed.body;
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body, 'utf8');
    }
    if (!existingUris.has(seed.uri)) {
      sessionStore.upsertMemoryMeta({
        uri: seed.uri,
        scene: seed.scene,
        tier: seed.tier,
        summary: seed.summary,
        body,
      });
    }
  }
}

export function upsertMemory(params: {
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
  expiresAt?: string | null;
}): MemoryMeta {
  ensureMemoryStore();
  // 先校验 URI 合法性与 SQLite CAS 版本号，冲突时直接抛 409，绝不污染磁盘原文件
  const file = uriToFilePath(params.uri);
  const meta = sessionStore.upsertMemoryMeta(params);
  atomicWriteFile(file, params.body);
  return meta;
}

export function appendMemoryBullet(params: {
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  bullet: string;
  expiresAt?: string | null;
}): MemoryMeta {
  ensureMemoryStore();
  const file = uriToFilePath(params.uri);
  const current = existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : `# ${params.summary}`;
  if (current.includes(params.bullet.trim())) {
    const existing = sessionStore.listMemoryMeta().find((m) => m.uri === params.uri);
    if (existing) return existing;
  }
  const tag = params.expiresAt ? ` [有效期至 ${params.expiresAt.slice(0, 10)}]` : '';
  const nextBody = `${current}\n- ${params.bullet.trim()}${tag}\n`;
  return upsertMemory({
    uri: params.uri,
    scene: params.scene,
    tier: params.tier,
    summary: params.summary,
    body: nextBody,
    expiresAt: params.expiresAt,
  });
}

export function readMemory(
  uri: string,
  options?: { trackHit?: boolean },
): { meta: MemoryMeta | null; content: string } {
  ensureMemoryStore();
  const file = uriToFilePath(uri);
  if (!existsSync(file)) throw new Error(`未找到记忆条目：${uri}`);
  if (options?.trackHit !== false) {
    sessionStore.bumpMemoryHit(uri);
  }
  const meta = sessionStore.listMemoryMeta().find((m) => m.uri === uri) ?? null;
  return { meta, content: readFileSync(file, 'utf8') };
}

export function deleteMemory(uri: string): boolean {
  ensureMemoryStore();
  const file = uriToFilePath(uri);
  if (existsSync(file)) {
    unlinkSync(file);
  }
  return sessionStore.deleteMemoryMeta(uri);
}

export function searchMemory(query: string): MemoryMeta[] {
  ensureMemoryStore();
  const uris = new Set(sessionStore.searchMemoryUris(query));
  const now = Date.now();
  return sessionStore
    .listMemoryMeta()
    .filter((m) => uris.has(m.uri) && (!m.expiresAt || Date.parse(m.expiresAt) > now));
}

/**
 * OpenViking 渐进式披露装配：
 * 启动只加载 L0 摘要 + L1 概览 + 未过期 L7 意图（严控预算），L2 详情按需由模型调 memory_read 下钻
 */
export function buildMemoryPrompt(maxChars = 2200): string {
  ensureMemoryStore();
  const now = Date.now();
  const items = sessionStore
    .listMemoryMeta()
    .filter((m) => !m.expiresAt || Date.parse(m.expiresAt) > now);

  const l0Lines = items.map((m) => `- [${m.tier}/${m.scene}] ${m.uri} (v${m.version}): ${m.summary}`);

  const l1Sections: string[] = [];
  for (const m of items.filter((i) => i.tier === 'L0' || i.tier === 'L1')) {
    const file = uriToFilePath(m.uri);
    if (existsSync(file)) {
      l1Sections.push(readFileSync(file, 'utf8').trim());
    }
  }

  const prompt = [
    '## 长期记忆索引（OpenViking L0/L1 渐进装配）',
    ...l0Lines,
    '',
    ...l1Sections,
    '',
    '提示：如需读取 L2 记忆原文或检索历史记录，请调用 `memory_search` 或 `memory_read`。',
  ].join('\n');

  return prompt.length > maxChars ? `${prompt.slice(0, maxChars)}\n...（记忆上下文已按预算截断）` : prompt;
}
