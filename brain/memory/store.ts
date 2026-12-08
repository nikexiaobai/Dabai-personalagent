import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { MemoryGovernanceResult, MemoryMeta, MemoryScene, MemoryScope, MemoryTier } from '@dabai/shared';
import { sessionStore } from '../storage/sessionStore.ts';

const STORE_ROOT = resolve(process.env.DABAI_MEMORY_DIR?.trim() || join(import.meta.dirname, 'store'));
const BULLET_EXPIRY_RE = /\[有效期至\s*(\d{4}-\d{2}-\d{2})\]/;

export function agentMemoryScope(agentId?: string | null): MemoryScope {
  const clean = (agentId ?? '').trim();
  if (!clean || clean === 'dabai') return 'global';
  return `agent:${clean}`;
}

export function visibleScopesForAgent(agentId?: string | null): MemoryScope[] {
  const own = agentMemoryScope(agentId);
  return own === 'global' ? ['global'] : ['global', own];
}

function getShanghaiDateStr(nowMs = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

export function canonicalizeMemoryUri(uri: string): string {
  const raw = uri.trim().replace(/\\/g, '/');
  const body = raw.replace(/^dabai:\/\//i, '').replace(/^\/+/, '');
  if (!body || body.endsWith('/') || body.includes('..') || body.includes('\0') || /[\r\n]/.test(body)) {
    throw new Error(`非法记忆 URI：${uri}`);
  }
  const withoutExt = body.replace(/\.md$/i, '');
  const segments = withoutExt.split('/');
  if (!withoutExt || segments.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`非法记忆 URI：${uri}`);
  }
  return `dabai://${withoutExt}`;
}

export function uriToFilePath(uri: string): string {
  const canonical = canonicalizeMemoryUri(uri);
  const clean = canonical.slice('dabai://'.length);
  const rel = `${clean}.md`;
  const target = resolve(STORE_ROOT, rel);
  const relFromRoot = relative(STORE_ROOT, target);
  if (
    !relFromRoot ||
    relFromRoot.startsWith('..') ||
    isAbsolute(relFromRoot) ||
    resolve(STORE_ROOT, relFromRoot) !== target
  ) {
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
  scope: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
}> = [
  {
    uri: 'dabai://profile/preferences',
    scope: 'global',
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
    scope: 'global',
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
    scope: 'global',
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
    scope: 'global',
    scene: 'intention',
    tier: 'L1',
    summary: '当前短期目标与待办（支持单条自动过期清理）',
    body: '# 当前短期意图与待办\n- 持续打磨 Dabai 的持久化、记忆与云沙箱闭环。\n',
  },
];

const MEMORY_SEEDS_META_KEY = 'memory_seeds_initialized';
let bootstrapped = false;

export function ensureMemoryStore(options?: { forceCheck?: boolean }): void {
  if (bootstrapped && !options?.forceCheck) return;
  bootstrapped = true;
  mkdirSync(STORE_ROOT, { recursive: true });

  const existingMetas = sessionStore.listMemoryMeta();
  const alreadySeeded = sessionStore.getAppMeta(MEMORY_SEEDS_META_KEY) === '1';

  // 默认种子记忆仅在「全新空库首次启动」时写入一次；一旦初始化完成即永久记入 SQLite，
  // 后续用户删除任意记忆（哪怕删光全部默认记忆）重启服务也绝不再自动复活。
  if (!alreadySeeded) {
    if (existingMetas.length === 0) {
      for (const seed of DEFAULT_SEEDS) {
        const file = uriToFilePath(seed.uri);
        const body = existsSync(file) ? readFileSync(file, 'utf8') : seed.body;
        if (!existsSync(file)) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, body, 'utf8');
        }
        sessionStore.upsertMemoryMeta({
          uri: seed.uri,
          scope: seed.scope,
          scene: seed.scene,
          tier: seed.tier,
          summary: seed.summary,
          body,
        });
      }
    }
    sessionStore.setAppMeta(MEMORY_SEEDS_META_KEY, '1');
  }

  // 若旧库刚从 unicode61 升级到 trigram 重建了 memory_fts，启动时自动回灌全文索引
  const allMetas = sessionStore.listMemoryMeta();
  if (allMetas.length > 0 && sessionStore.countMemoryFts() < allMetas.length) {
    for (const meta of allMetas) {
      try {
        const file = uriToFilePath(meta.uri);
        const body = existsSync(file) ? readFileSync(file, 'utf8') : '';
        sessionStore.reindexMemoryFtsEntry(meta.uri, meta.scope, meta.summary, body);
      } catch {
        // skip corrupted URI
      }
    }
  }
}

export function listMemories(scopes?: readonly MemoryScope[]): MemoryMeta[] {
  ensureMemoryStore();
  return sessionStore.listMemoryMeta(scopes);
}

export function upsertMemory(params: {
  uri: string;
  scope?: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
  expiresAt?: string | null;
}): MemoryMeta {
  ensureMemoryStore();
  const canonicalUri = canonicalizeMemoryUri(params.uri);
  // 先校验 URI 合法性与 SQLite CAS 版本号，冲突时直接抛 409，绝不污染磁盘原文件
  const file = uriToFilePath(canonicalUri);
  const meta = sessionStore.upsertMemoryMeta({ ...params, uri: canonicalUri });
  atomicWriteFile(file, params.body);
  return meta;
}

export function appendMemoryBullet(params: {
  uri: string;
  scope?: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  bullet: string;
  bulletExpiresAt?: string | null;
  expiresAt?: string | null;
}): MemoryMeta {
  ensureMemoryStore();
  const canonicalUri = canonicalizeMemoryUri(params.uri);
  const file = uriToFilePath(canonicalUri);
  const current = existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : `# ${params.summary}`;
  const cleanBullet = params.bullet.trim();
  if (current.includes(cleanBullet)) {
    const existing = sessionStore.getMemoryMeta(canonicalUri);
    if (existing) return existing;
  }
  const expTag = params.bulletExpiresAt ? ` [有效期至 ${params.bulletExpiresAt.slice(0, 10)}]` : '';
  const nextBody = `${current}\n- ${cleanBullet}${expTag}\n`;
  return upsertMemory({
    uri: canonicalUri,
    scope: params.scope,
    scene: params.scene,
    tier: params.tier,
    summary: params.summary,
    body: nextBody,
    expiresAt: params.expiresAt ?? null,
  });
}

export function readMemory(
  uri: string,
  options?: { trackHit?: boolean; agentId?: string | null },
): { meta: MemoryMeta | null; content: string } {
  ensureMemoryStore();
  const canonicalUri = canonicalizeMemoryUri(uri);
  const file = uriToFilePath(canonicalUri);
  const meta = sessionStore.getMemoryMeta(canonicalUri);
  if (options?.agentId !== undefined && meta) {
    const allowed = visibleScopesForAgent(options.agentId);
    if (!allowed.includes(meta.scope)) {
      throw new Error(`权限隔离：当前角色无权读取其他助手的私有记忆（${canonicalUri}）`);
    }
  }
  if (!existsSync(file)) throw new Error(`未找到记忆条目：${canonicalUri}`);
  if (options?.trackHit !== false) {
    sessionStore.bumpMemoryHit(canonicalUri);
  }
  const freshMeta = sessionStore.getMemoryMeta(canonicalUri);
  return { meta: freshMeta, content: readFileSync(file, 'utf8') };
}

export function deleteMemory(uri: string): boolean {
  ensureMemoryStore();
  const canonicalUri = canonicalizeMemoryUri(uri);
  const file = uriToFilePath(canonicalUri);
  if (existsSync(file)) {
    unlinkSync(file);
  }
  return sessionStore.deleteMemoryMeta(canonicalUri);
}

export function purgeAgentMemories(agentId: string): number {
  const scope = agentMemoryScope(agentId);
  if (scope === 'global') return 0;
  const uris = sessionStore.deleteMemoriesByScope(scope);
  for (const uri of uris) {
    try {
      const file = uriToFilePath(uri);
      if (existsSync(file)) unlinkSync(file);
    } catch {
      // ignore missing file
    }
  }
  return uris.length;
}

export function searchMemory(
  query: string,
  options?: { agentId?: string | null; scopes?: readonly MemoryScope[]; limit?: number },
): MemoryMeta[] {
  ensureMemoryStore();
  const scopes =
    options?.scopes ?? (options?.agentId !== undefined ? visibleScopesForAgent(options.agentId) : undefined);
  const uris = sessionStore.searchMemoryUris(query, { scopes, limit: options?.limit ?? 6 });
  if (uris.length === 0) return [];
  const now = Date.now();
  const metaMap = new Map(sessionStore.listMemoryMeta(scopes).map((m) => [m.uri, m]));
  const ordered: MemoryMeta[] = [];
  for (const uri of uris) {
    const m = metaMap.get(uri);
    if (m && (!m.expiresAt || Date.parse(m.expiresAt) > now)) {
      ordered.push(m);
    }
  }
  return ordered;
}

function stripExpiredBullets(content: string, todayStr: string): { nextContent: string; pruned: number; deduped: boolean } {
  const lines = content.split('\n');
  const seenBullets = new Set<string>();
  const kept: string[] = [];
  let pruned = 0;
  let deduped = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      const m = BULLET_EXPIRY_RE.exec(trimmed);
      if (m && m[1] < todayStr) {
        pruned += 1;
        continue;
      }
      const normKey = trimmed.replace(BULLET_EXPIRY_RE, '').replace(/\s+/g, ' ').trim();
      if (seenBullets.has(normKey)) {
        deduped = true;
        continue;
      }
      seenBullets.add(normKey);
    }
    kept.push(line);
  }

  return { nextContent: kept.join('\n').replace(/\n{3,}/g, '\n\n'), pruned, deduped };
}

/**
 * 定期记忆治理：
 * 1. 清理文件级过期的记忆条目
 * 2. 清理 Markdown 内单条过期的 `[有效期至 YYYY-MM-DD]` 待办
 * 3. 对重复 bullet 自动去重并原子回写（保留版本号递增与 FTS5 同步）
 */
export function governMemories(nowMs = Date.now()): MemoryGovernanceResult {
  ensureMemoryStore();
  const todayStr = getShanghaiDateStr(nowMs);
  let expiredRemoved = 0;
  let bulletsPruned = 0;
  let deduplicatedFiles = 0;

  for (const meta of sessionStore.listMemoryMeta()) {
    if (meta.expiresAt && Date.parse(meta.expiresAt) <= nowMs) {
      if (deleteMemory(meta.uri)) expiredRemoved += 1;
      continue;
    }

    const file = uriToFilePath(meta.uri);
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, 'utf8');
    const { nextContent, pruned, deduped } = stripExpiredBullets(raw, todayStr);
    if (pruned > 0 || deduped) {
      upsertMemory({
        uri: meta.uri,
        scope: meta.scope,
        scene: meta.scene,
        tier: meta.tier,
        summary: meta.summary,
        body: nextContent,
        expectedVersion: meta.version,
        expiresAt: meta.expiresAt ?? null,
      });
      bulletsPruned += pruned;
      if (deduped) deduplicatedFiles += 1;
    }
  }

  return { expiredRemoved, bulletsPruned, deduplicatedFiles };
}

/**
 * OpenViking 渐进式披露装配（支持角色记忆隔离，三档严格区分行为）：
 * - L0（始终记住）：最高优先级，启动必带完整 Markdown 正文（自动滤除已过期单条待办）
 * - L1（只带摘要）：启动仅带一句话摘要 + URI，不塞正文；需要细节由模型调 memory_read 翻全文
 * - L2（隐藏归档）：启动连摘要都不注入（零上下文开销），仅提示归档数量，由模型调 memory_search 按需检索
 */
export function buildMemoryPrompt(options?: { agentId?: string | null; maxChars?: number } | number): string {
  ensureMemoryStore();
  const maxChars = typeof options === 'number' ? options : (options?.maxChars ?? 16_000);
  const agentId = typeof options === 'number' ? 'dabai' : (options?.agentId ?? 'dabai');
  const scopes = visibleScopesForAgent(agentId);
  const now = Date.now();
  const todayStr = getShanghaiDateStr(now);

  const items = sessionStore
    .listMemoryMeta(scopes)
    .filter((m) => !m.expiresAt || Date.parse(m.expiresAt) > now);

  const l0Items = items.filter((m) => m.tier === 'L0');
  const l1Items = items.filter((m) => m.tier === 'L1');
  const l2Items = items.filter((m) => m.tier === 'L2');

  const sections: string[] = ['## 长期记忆（三层渐进装配 · 角色隔离）'];

  // L0：始终记住 —— 注入完整正文（最高优先级）
  if (l0Items.length > 0) {
    sections.push('### 始终记住（L0 · 完整正文）');
    for (const m of l0Items) {
      const file = uriToFilePath(m.uri);
      const scopeTag = m.scope === 'global' ? '全局' : '私有';
      if (existsSync(file)) {
        const { nextContent } = stripExpiredBullets(readFileSync(file, 'utf8'), todayStr);
        if (nextContent.trim()) {
          sections.push(`[${m.uri} · ${scopeTag} · v${m.version}]\n${nextContent.trim()}`);
        }
      }
    }
  }

  // L1：只带摘要 —— 仅给一句话索引，不塞正文
  if (l1Items.length > 0) {
    sections.push('### 常用背景（L1 · 仅摘要，需细节请调用 memory_read）');
    for (const m of l1Items) {
      const scopeTag = m.scope === 'global' ? '全局' : '私有';
      sections.push(`- [${m.scene}/${scopeTag}] ${m.uri} (v${m.version}): ${m.summary}`);
    }
  }

  // L2：隐藏归档 —— 启动零注入，仅告知存在归档供检索
  if (l2Items.length > 0) {
    sections.push(
      `### 隐藏归档（L2 · 共 ${l2Items.length} 条未加载，聊到历史踩坑或具体细节时请调用 memory_search 检索）`,
    );
  }

  sections.push(
    '提示：读取 L1 完整正文请调 `memory_read`；检索 L2 隐藏归档请调 `memory_search`；用户要求记住新信息时请调 `memory_write`。',
  );

  const prompt = sections.join('\n\n');
  return prompt.length > maxChars ? `${prompt.slice(0, maxChars)}\n...（记忆上下文已按预算截断）` : prompt;
}
