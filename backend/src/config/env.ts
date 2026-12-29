import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  port: number;
  repoRoot: string;
  dataDir: string;
  sessionsDir: string;
  tracesDir: string;
  memoryFile: string;
  skillsDir: string;
  workspaceDir: string;
  llmApiKey: string;
  llmBaseUrl: string;
  llmModel: string;
  confirmTimeoutMs: number;
}

function loadDotEnv(envPath: string): void {
  if (!existsSync(envPath)) return;

  const raw = readFileSync(envPath, 'utf-8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parsePositiveInt(name: string, raw: string, fallback: number): number {
  if (raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected a positive integer, got "${raw}"`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  const currentFile = fileURLToPath(import.meta.url);
  // backend/src/config/env.ts -> repo root is three levels up.
  const repoRoot = path.resolve(path.dirname(currentFile), '..', '..', '..');
  loadDotEnv(path.join(repoRoot, '.env'));

  const port = parsePositiveInt('PORT', process.env.PORT ?? '', 8787);
  if (port > 65535) {
    throw new Error(`Invalid PORT: expected 1-65535, got ${port}`);
  }

  const confirmTimeoutMs = parsePositiveInt(
    'CONFIRM_TIMEOUT_MS',
    process.env.CONFIRM_TIMEOUT_MS ?? '',
    60000,
  );
  if (confirmTimeoutMs > 2_147_483_647) {
    throw new Error('Invalid CONFIRM_TIMEOUT_MS: exceeds the Node.js timer limit');
  }

  const dataDir = path.join(repoRoot, 'data');
  const workspaceRaw = process.env.WORKSPACE_DIR?.trim() ?? '';
  const workspaceDir = workspaceRaw
    ? path.resolve(repoRoot, workspaceRaw)
    : repoRoot;
  if (!existsSync(workspaceDir) || !statSync(workspaceDir).isDirectory()) {
    throw new Error(`Invalid WORKSPACE_DIR: not an existing directory: ${workspaceDir}`);
  }

  const llmBaseUrl = (
    process.env.LLM_BASE_URL?.trim() || 'https://api.openai.com/v1'
  ).replace(/\/+$/, '');
  try {
    const parsed = new URL(llmBaseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('unsupported protocol');
    }
  } catch {
    throw new Error(`Invalid LLM_BASE_URL: ${llmBaseUrl}`);
  }

  return {
    port,
    repoRoot,
    dataDir,
    sessionsDir: path.join(dataDir, 'sessions'),
    tracesDir: path.join(dataDir, 'traces'),
    memoryFile: path.join(dataDir, 'MEMORY.md'),
    skillsDir: path.join(dataDir, 'skills'),
    workspaceDir,
    llmApiKey: process.env.LLM_API_KEY?.trim() ?? '',
    llmBaseUrl,
    llmModel: process.env.LLM_MODEL?.trim() || 'gpt-4o-mini',
    confirmTimeoutMs,
  };
}
