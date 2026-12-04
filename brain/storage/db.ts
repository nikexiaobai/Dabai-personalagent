import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initSchema } from './schema.ts';

const DB_PATH = process.env.DABAI_DB_PATH?.trim() || join(import.meta.dirname, 'dabai.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
initSchema(db);

export const nowIso = (): string => new Date().toISOString();

export const shortHash = (v: unknown): string =>
  createHash('sha256').update(JSON.stringify(v ?? {})).digest('hex').slice(0, 16);

export function closeDb(): void {
  try {
    db.close();
  } catch {
    // already closed
  }
}
