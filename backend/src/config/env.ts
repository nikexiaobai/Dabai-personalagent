import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  port: number;
  repoRoot: string;
  dataDir: string;
  sessionsDir: string;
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

export function loadConfig(): AppConfig {
  const currentFile = fileURLToPath(import.meta.url);
  // backend/src/config/env.ts -> repo root is 3 levels up
  const repoRoot = path.resolve(path.dirname(currentFile), '..', '..', '..');
  loadDotEnv(path.join(repoRoot, '.env'));

  const port = Number.parseInt(process.env.PORT ?? '8787', 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${process.env.PORT}`);
  }

  const confirmTimeoutMs = Number.parseInt(
    process.env.CONFIRM_TIMEOUT_MS ?? '60000',
    10,
  );
  const dataDir = path.join(repoRoot, 'data');
  const workspaceRaw = process.env.WORKSPACE_DIR?.trim();
  const workspaceDir = workspaceRaw
    ? path.resolve(repoRoot, workspaceRaw)
    : repoRoot;

  return {
    port,
    repoRoot,
    dataDir,
    sessionsDir: path.join(dataDir, 'sessions'),
    memoryFile: path.join(dataDir, 'MEMORY.md'),
    skillsDir: path.join(dataDir, 'skills'),
    workspaceDir,
    llmApiKey: process.env.LLM_API_KEY?.trim() ?? '',
    llmBaseUrl: (
      process.env.LLM_BASE_URL?.trim() || 'https://api.openai.com/v1'
    ).replace(/\/+$/, ''),
    llmModel: process.env.LLM_MODEL?.trim() || 'gpt-4o-mini',
    confirmTimeoutMs:
      Number.isFinite(confirmTimeoutMs) && confirmTimeoutMs > 0
        ? confirmTimeoutMs
        : 60000,
  };
}
