import type { MemoryMeta, MemoryScene, MemoryScope, MemoryTier } from '@dabai/shared';
import { db, nowIso } from '../db.ts';

interface MemoryMetaRow {
  uri: string;
  scope: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  version: number;
  expires_at: string | null;
  hit_count: number;
  updated_at: string;
}

function rowToMemoryMeta(r: MemoryMetaRow): MemoryMeta {
  return {
    uri: r.uri,
    scope: r.scope || 'global',
    scene: r.scene,
    tier: r.tier,
    summary: r.summary,
    version: r.version,
    expiresAt: r.expires_at,
    hitCount: r.hit_count,
    updatedAt: r.updated_at,
  };
}

export const memoryRepo = {
  upsertMemoryMeta(params: {
    uri: string;
    scope?: MemoryScope;
    scene: MemoryScene;
    tier: MemoryTier;
    summary: string;
    body: string;
    expectedVersion?: number;
    expiresAt?: string | null;
  }): MemoryMeta {
    const ts = nowIso();

    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare(`SELECT scope, version, hit_count FROM memory_meta WHERE uri = ?`).get(params.uri) as
        | { scope: MemoryScope; version: number; hit_count: number }
        | undefined;

      const actualVersion = existing?.version ?? 0;
      if (params.expectedVersion !== undefined && actualVersion !== params.expectedVersion) {
        throw new Error(`记忆版本冲突 (CAS): ${params.uri} 当前为 v${actualVersion}，预期 v${params.expectedVersion}`);
      }

      const scope: MemoryScope = params.scope ?? existing?.scope ?? 'global';
      const nextVersion = existing ? existing.version + 1 : 1;
      const hitCount = existing?.hit_count ?? 0;

      db.prepare(
        `INSERT INTO memory_meta (uri, scope, scene, tier, summary, version, expires_at, hit_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(uri) DO UPDATE SET
           scope = excluded.scope,
           scene = excluded.scene,
           tier = excluded.tier,
           summary = excluded.summary,
           version = excluded.version,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      ).run(params.uri, scope, params.scene, params.tier, params.summary, nextVersion, params.expiresAt ?? null, hitCount, ts);

      db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(params.uri);
      db.prepare(`INSERT INTO memory_fts (uri, scope, summary, body) VALUES (?, ?, ?, ?)`).run(
        params.uri,
        scope,
        params.summary,
        params.body,
      );
      db.exec('COMMIT');

      return {
        uri: params.uri,
        scope,
        scene: params.scene,
        tier: params.tier,
        summary: params.summary,
        version: nextVersion,
        expiresAt: params.expiresAt ?? null,
        hitCount,
        updatedAt: ts,
      };
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  },

  reindexMemoryFtsEntry(uri: string, scope: MemoryScope, summary: string, body: string): void {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(uri);
      db.prepare(`INSERT INTO memory_fts (uri, scope, summary, body) VALUES (?, ?, ?, ?)`).run(uri, scope, summary, body);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  },

  countMemoryFts(): number {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM memory_fts`).get() as { cnt: number };
    return row.cnt;
  },

  getMemoryMeta(uri: string): MemoryMeta | null {
    const r = db.prepare(`SELECT * FROM memory_meta WHERE uri = ?`).get(uri) as MemoryMetaRow | undefined;
    return r ? rowToMemoryMeta(r) : null;
  },

  listMemoryMeta(scopes?: readonly MemoryScope[]): MemoryMeta[] {
    const rows = (
      scopes && scopes.length > 0
        ? db
            .prepare(
              `SELECT * FROM memory_meta WHERE scope IN (${scopes.map(() => '?').join(', ')}) ORDER BY updated_at DESC`,
            )
            .all(...scopes)
        : db.prepare(`SELECT * FROM memory_meta ORDER BY updated_at DESC`).all()
    ) as unknown as MemoryMetaRow[];
    return rows.map(rowToMemoryMeta);
  },

  searchMemoryUris(query: string, options?: { scopes?: readonly MemoryScope[]; limit?: number }): string[] {
    const limit = options?.limit ?? 6;
    const scopes = options?.scopes && options.scopes.length > 0 ? [...new Set(options.scopes)] : null;
    const clean = query.trim().replace(/["'*():]/g, ' ').replace(/\s+/g, ' ');
    if (!clean) return [];

    const scopeClause = scopes ? ` AND scope IN (${scopes.map(() => '?').join(', ')})` : '';
    const scopeArgs = scopes ?? [];

    // 中文 / 英文 3 字以上优先走 SQLite FTS5 trigram 倒排检索（按 BM25 相关性排序）
    const tokens = clean.split(' ').filter((t) => t.length >= 3);
    if (tokens.length > 0) {
      const andExpr = tokens.map((t) => `"${t}"`).join(' AND ');
      try {
        const ftsRows = db
          .prepare(
            `SELECT uri FROM memory_fts WHERE memory_fts MATCH ?${scopeClause} ORDER BY bm25(memory_fts) LIMIT ?`,
          )
          .all(andExpr, ...scopeArgs, limit) as Array<{ uri: string }>;
        if (ftsRows.length > 0) return ftsRows.map((r) => r.uri);

        if (tokens.length > 1) {
          const orExpr = tokens.map((t) => `"${t}"`).join(' OR ');
          const orRows = db
            .prepare(
              `SELECT uri FROM memory_fts WHERE memory_fts MATCH ?${scopeClause} ORDER BY bm25(memory_fts) LIMIT ?`,
            )
            .all(orExpr, ...scopeArgs, limit) as Array<{ uri: string }>;
          if (orRows.length > 0) return orRows.map((r) => r.uri);
        }
      } catch {
        // ignore FTS syntax edge cases
      }
    }

    // 1-2 字短词或兜底查询走 LIKE 子串匹配（同样严格受 scope 隔离约束）
    const pattern = `%${clean}%`;
    const fallback = db
      .prepare(
        `SELECT uri FROM memory_fts WHERE (summary LIKE ? OR body LIKE ?)${scopeClause} LIMIT ?`,
      )
      .all(pattern, pattern, ...scopeArgs, limit) as Array<{ uri: string }>;
    return fallback.map((r) => r.uri);
  },

  bumpMemoryHit(uri: string): void {
    db.prepare(`UPDATE memory_meta SET hit_count = hit_count + 1 WHERE uri = ?`).run(uri);
  },

  deleteMemoryMeta(uri: string): boolean {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM memory_fts WHERE uri = ?`).run(uri);
      const changed = Number(db.prepare(`DELETE FROM memory_meta WHERE uri = ?`).run(uri).changes) > 0;
      db.exec('COMMIT');
      return changed;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  },

  deleteMemoriesByScope(scope: MemoryScope): string[] {
    const rows = db
      .prepare(`SELECT uri FROM memory_meta WHERE scope = ?`)
      .all(scope) as Array<{ uri: string }>;
    if (rows.length === 0) return [];
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM memory_fts WHERE scope = ?`).run(scope);
      db.prepare(`DELETE FROM memory_meta WHERE scope = ?`).run(scope);
      db.exec('COMMIT');
      return rows.map((r) => r.uri);
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  },

  getAppMeta(key: string): string | null {
    const row = db.prepare(`SELECT value FROM app_meta WHERE key = ?`).get(key) as { value: string } | undefined;
    return row ? row.value : null;
  },

  setAppMeta(key: string, value: string): void {
    db.prepare(
      `INSERT INTO app_meta (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, value, nowIso());
  },
};
