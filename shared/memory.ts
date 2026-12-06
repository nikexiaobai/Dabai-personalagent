/** 三层角色隔离记忆 */

export type MemoryScene = 'profile' | 'project' | 'intention';
export type MemoryTier = 'L0' | 'L1' | 'L2';
/** 'global' 为全局共享记忆；'agent:<id>' 为指定专项助手私有记忆 */
export type MemoryScope = 'global' | `agent:${string}`;

const AGENT_SCOPE_RE = /^agent:[a-zA-Z0-9_-]{1,64}$/;

export function isValidMemoryScope(scope: unknown): scope is MemoryScope {
  return scope === 'global' || (typeof scope === 'string' && AGENT_SCOPE_RE.test(scope));
}

export interface MemoryMeta {
  uri: string;
  scope: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  version: number;
  expiresAt?: string | null;
  hitCount: number;
  updatedAt: string;
}

export interface MemoryDetail {
  meta: MemoryMeta;
  content: string;
}

export interface UpsertMemoryRequest {
  uri: string;
  scope?: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
  expiresAt?: string | null;
}

export interface MemoryGovernanceResult {
  expiredRemoved: number;
  bulletsPruned: number;
  deduplicatedFiles: number;
}

export const VALID_MEMORY_SCENES: readonly MemoryScene[] = ['profile', 'project', 'intention'];
export const VALID_MEMORY_TIERS: readonly MemoryTier[] = ['L0', 'L1', 'L2'];
