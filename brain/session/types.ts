import type { AgentEvent, AgentProfile, GlobalEvent, PromptMode, QueuedPrompt } from '@dabai/shared';
import type { ToolImageAttachment } from '../skills/types.ts';

export const MAX_TURNS = 24;
export const MAX_TURN_VISION_IMAGES = 2;
export const LOCK_HEARTBEAT_MS = 20_000;
export const SANDBOX_IDLE_PAUSE_MS = 5 * 60_000;

export interface ActiveRun {
  runId: string;
  token: number;
  abort: AbortController;
  liveText: Map<string, string>;
}

export interface AgentLoopParams {
  sessionId: string;
  runId: string;
  token: number;
  active: ActiveRun;
  initialUserText: string;
  isFirstTurn: boolean;
  agent: AgentProfile | null;
  notifyOnFinish: boolean;
  ephemeralContinuation?: string;
  ephemeralImages?: ToolImageAttachment[];
}

export type WorkerLifecycleEvent =
  | { state: 'working'; summary?: string }
  | { state: 'needs_human'; reason: string }
  | { state: 'done'; summary: string }
  | { state: 'failed'; reason: string }
  | { state: 'aborted' };

export interface AgentLoopDeps {
  owner: string;
  emit: (sessionId: string, event: AgentEvent) => void;
  emitGlobal: (event: GlobalEvent) => void;
  pushSession: (sessionId: string) => void;
  hasSessionViewer: (sessionId: string) => boolean;
  takeQueue: (sessionId: string, mode: PromptMode, onlyFirst?: boolean) => QueuedPrompt[];
  clearQueue: (sessionId: string) => void;
  clearActiveRun: (sessionId: string) => void;
  onWorkerLifecycle?: (sessionId: string, event: WorkerLifecycleEvent) => void;
}
