import {
  isValidMemoryScope,
  VALID_MEMORY_SCENES,
  VALID_MEMORY_TIERS,
  type MemoryScope,
  type UpsertMemoryRequest,
} from '@dabai/shared';
import { Hono } from 'hono';
import {
  deleteMemory,
  ensureMemoryStore,
  governMemories,
  readMemory,
  searchMemory,
  upsertMemory,
} from '../memory/store.ts';
import { sessionStore } from '../storage/sessionStore.ts';

export const memoryRoutes = new Hono();

memoryRoutes.get('/', (c) => {
  ensureMemoryStore();
  const scopeRaw = c.req.query('scope')?.trim();
  const query = c.req.query('q')?.trim();

  if (scopeRaw && !isValidMemoryScope(scopeRaw)) {
    return c.json({ error: '无效的 scope 参数（仅支持 global 或 agent:<id>）' }, 400);
  }
  const scopes = scopeRaw ? [scopeRaw as MemoryScope] : undefined;

  if (query) {
    return c.json({ memories: searchMemory(query, { scopes, limit: 30 }) });
  }
  return c.json({ memories: sessionStore.listMemoryMeta(scopes) });
});

memoryRoutes.post('/govern', (c) => {
  const result = governMemories();
  return c.json({ result });
});

memoryRoutes.get('/detail', (c) => {
  const uri = c.req.query('uri')?.trim();
  if (!uri) return c.json({ error: '缺少 uri 参数' }, 400);
  try {
    const { meta, content } = readMemory(uri, { trackHit: false });
    if (!meta) return c.json({ error: '记忆不存在' }, 404);
    return c.json({ meta, content });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '读取记忆失败' }, 404);
  }
});

memoryRoutes.put('/', async (c) => {
  const body = await c.req.json<Partial<UpsertMemoryRequest>>().catch(() => null);
  if (!body?.uri?.trim() || !body.scene || !body.tier || !body.summary?.trim() || typeof body.body !== 'string') {
    return c.json({ error: 'uri、scene、tier、summary、body 不能为空' }, 400);
  }
  if (body.scope !== undefined && !isValidMemoryScope(body.scope)) {
    return c.json({ error: 'scope 仅支持 global 或 agent:<id>' }, 400);
  }
  if (!VALID_MEMORY_SCENES.includes(body.scene)) {
    return c.json({ error: `scene 仅支持 ${VALID_MEMORY_SCENES.join(' / ')}` }, 400);
  }
  if (!VALID_MEMORY_TIERS.includes(body.tier)) {
    return c.json({ error: `tier 仅支持 ${VALID_MEMORY_TIERS.join(' / ')}` }, 400);
  }
  if (body.body.length > 200_000) {
    return c.json({ error: '记忆正文不能超过 200,000 字符' }, 400);
  }
  if (body.expectedVersion !== undefined && (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 0)) {
    return c.json({ error: 'expectedVersion 必须为非负整数' }, 400);
  }
  if (body.expiresAt && Number.isNaN(Date.parse(body.expiresAt))) {
    return c.json({ error: 'expiresAt 不是有效的时间格式' }, 400);
  }
  try {
    const memory = upsertMemory({
      uri: body.uri.trim(),
      scope: body.scope,
      scene: body.scene,
      tier: body.tier,
      summary: body.summary.trim(),
      body: body.body,
      expectedVersion: body.expectedVersion,
      expiresAt: body.expiresAt ?? null,
    });
    return c.json({ memory });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '保存记忆失败';
    return c.json({ error: msg }, msg.includes('CAS') ? 409 : 400);
  }
});

memoryRoutes.delete('/', (c) => {
  const uri = c.req.query('uri')?.trim();
  if (!uri) return c.json({ error: '缺少 uri 参数' }, 400);
  try {
    return c.json({ deleted: deleteMemory(uri) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : '删除记忆失败' }, 400);
  }
});
