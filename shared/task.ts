/** 待办任务与 Super-Agent Worker */

export type TaskStatus = 'todo' | 'working' | 'needs_human' | 'done' | 'failed';
export type TaskPriority = 'low' | 'medium' | 'high';
export type TaskKind = 'manual' | 'agent';
export type TaskTriggerSource = 'user_ui' | 'router_chat' | 'scheduled';

export interface TaskTimelineEntry {
  at: string;
  kind: 'created' | 'dispatched' | 'status_changed' | 'needs_human' | 'completed' | 'failed' | 'note';
  summary: string;
}

export interface TaskItem {
  id: string;
  title: string;
  /** Super-Agent 任务授权目标与执行边界（Mandate） */
  mandate?: string;
  notes?: string;
  kind: TaskKind;
  status: TaskStatus;
  priority: TaskPriority;
  triggerSource: TaskTriggerSource;
  dueAt?: string | null;
  /** 发起该任务的来源对话 ID（例如 Router 主对话） */
  sourceSessionId?: string | null;
  /** 后台独立 Worker 执行会话 ID（worker-<taskId>） */
  workerSessionId?: string | null;
  /** 负责执行的助手角色 ID（默认 dabai） */
  assigneeAgentId?: string | null;
  /** 当 status 为 needs_human 或 failed 时的具体原因 */
  attentionReason?: string | null;
  /** Worker 完成后自动回写的结构化交付摘要 */
  resultSummary?: string | null;
  /** 从创建、派发到执行交付的全链路时间线 */
  timeline: TaskTimelineEntry[];
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskRequest {
  title: string;
  mandate?: string;
  notes?: string;
  kind?: TaskKind;
  priority?: TaskPriority;
  triggerSource?: TaskTriggerSource;
  dueAt?: string | null;
  sourceSessionId?: string | null;
  assigneeAgentId?: string | null;
  /** true 时建单后立即拉起独立后台 Worker 异步执行 */
  dispatchNow?: boolean;
}

export interface UpdateTaskRequest {
  title?: string;
  mandate?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  assigneeAgentId?: string | null;
}

export const VALID_TASK_STATUSES: readonly TaskStatus[] = ['todo', 'working', 'needs_human', 'done', 'failed'];
export const VALID_TASK_PRIORITIES: readonly TaskPriority[] = ['low', 'medium', 'high'];
export const VALID_TASK_KINDS: readonly TaskKind[] = ['manual', 'agent'];
