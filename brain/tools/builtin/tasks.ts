import {
  VALID_TASK_PRIORITIES,
  VALID_TASK_STATUSES,
  type TaskItem,
  type TaskPriority,
  type TaskStatus,
  type UpdateTaskRequest,
} from '@dabai/shared';
import { sessionStore } from '../../storage/sessionStore.ts';
import type { AgentTool } from '../types.ts';

let onTasksChanged: (() => void) | null = null;
let onDispatchTask: ((taskId: string) => TaskItem) | null = null;
let onUpdateTask: ((taskId: string, req: UpdateTaskRequest) => TaskItem | null) | null = null;
let onDeleteTask: ((taskId: string) => boolean) | null = null;

export function setTaskChangeNotifier(fn: () => void): void {
  onTasksChanged = fn;
}

export function setTaskDispatcher(fn: (taskId: string) => TaskItem): void {
  onDispatchTask = fn;
}

export function setTaskMutators(handlers: {
  updateTask: (taskId: string, req: UpdateTaskRequest) => TaskItem | null;
  deleteTask: (taskId: string) => boolean;
}): void {
  onUpdateTask = handlers.updateTask;
  onDeleteTask = handlers.deleteTask;
}

function notifyChanged(): void {
  try {
    onTasksChanged?.();
  } catch {
    // ignore
  }
}

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  high: '重要',
  medium: '普通',
  low: '低',
};

const STATUS_LABEL: Record<TaskStatus, string> = {
  needs_human: '需我拍板',
  working: '后台执行中',
  failed: '异常待重试',
  todo: '待办',
  done: '已完成',
};

export const listTasksTool: AgentTool = {
  name: 'list_tasks',
  title: '查看待办与后台任务',
  category: 'tasks',
  riskTier: 'L0',
  description: '查询任务工单与后台 Worker 的实时状态（待办、执行中、需人工拍板、已完成、失败）及交付摘要',
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['active', 'todo', 'working', 'needs_human', 'done', 'failed', 'all'],
        description: '筛选状态：active（未完成的全部，默认）、todo、working、needs_human、done、failed、all',
      },
      query: { type: 'string', description: '可选：按标题、目标或交付摘要关键词筛选' },
    },
    additionalProperties: false,
  },
  async execute(args) {
    const rawStatus = typeof args.status === 'string' ? args.status : 'active';
    const q = typeof args.query === 'string' ? args.query.trim() : undefined;
    let tasks =
      rawStatus === 'all' || rawStatus === 'active'
        ? sessionStore.listTasks({ q })
        : VALID_TASK_STATUSES.includes(rawStatus as TaskStatus)
          ? sessionStore.listTasks({ status: rawStatus as TaskStatus, q })
          : sessionStore.listTasks({ q });
    if (rawStatus === 'active') {
      tasks = tasks.filter((t) => t.status !== 'done');
    }
    if (tasks.length === 0) {
      return rawStatus === 'done' ? '目前还没有已完成的任务。' : '目前没有进行中或待办的任务。';
    }
    return tasks
      .map((t) => {
        const due = t.dueAt ? ` · 截止 ${t.dueAt}` : '';
        const extra =
          t.status === 'needs_human' && t.attentionReason
            ? ` · 卡点：${t.attentionReason}`
            : t.resultSummary
              ? ` · 交付摘要：${t.resultSummary.replace(/\s+/g, ' ').slice(0, 120)}`
              : t.notes
                ? ` · 备注：${t.notes.slice(0, 80)}`
                : '';
        return `- [${STATUS_LABEL[t.status]}] [${t.id}] (${PRIORITY_LABEL[t.priority]}) ${t.title}${due}${extra}`;
      })
      .join('\n');
  },
};

export const createTaskTool: AgentTool = {
  name: 'create_task',
  title: '新建个人待办',
  category: 'tasks',
  riskTier: 'L1',
  description: '为用户记下一条个人待办任务（不自动启动后台执行），实时同步到侧边栏与顶部任务控制台',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '简明清晰的任务标题（2~120字）' },
      notes: { type: 'string', description: '可选：补充细节或执行要点' },
      priority: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description: '优先级：high（重要）、medium（普通，默认）、low（低）',
      },
      dueAt: {
        type: 'string',
        description: '可选：截止日期或时间，建议 YYYY-MM-DD 或 YYYY-MM-DD HH:mm 格式',
      },
    },
    required: ['title'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title || title.length > 120) throw new Error('任务标题需在 1 ~ 120 字符之间');
    const notes = typeof args.notes === 'string' ? args.notes.trim().slice(0, 1000) : undefined;
    const rawPriority = typeof args.priority === 'string' ? args.priority : 'medium';
    const priority: TaskPriority = VALID_TASK_PRIORITIES.includes(rawPriority as TaskPriority)
      ? (rawPriority as TaskPriority)
      : 'medium';
    const dueAt = typeof args.dueAt === 'string' && args.dueAt.trim() ? args.dueAt.trim() : null;

    const created = sessionStore.createTask({
      title,
      notes,
      kind: 'manual',
      triggerSource: 'router_chat',
      priority,
      dueAt,
      sourceSessionId: ctx.sessionId,
      assigneeAgentId: ctx.agentId ?? 'dabai',
    });
    notifyChanged();
    return `已添加个人待办 [${created.id}]：${created.title}（优先级：${PRIORITY_LABEL[created.priority]}${created.dueAt ? `，截止：${created.dueAt}` : ''}）`;
  },
};

export const dispatchTaskTool: AgentTool = {
  name: 'dispatch_task',
  title: '派发后台 Worker 任务',
  category: 'tasks',
  riskTier: 'L1',
  description:
    'Super-Agent Router 核心工具：创建一个带明确目标边界（Mandate）的任务工单，并立即拉起独立后台 Worker 异步并行执行，不阻塞当前主对话',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '简洁的任务标题（4~80字）' },
      mandate: {
        type: 'string',
        description: '明确的任务目标、验收标准与约束边界，交由独立后台 Worker 自主推进',
      },
      priority: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description: '优先级：high（重要）、medium（普通，默认）、low（低）',
      },
      dueAt: { type: 'string', description: '可选：期望截止时间（YYYY-MM-DD）' },
    },
    required: ['title', 'mandate'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const mandate = typeof args.mandate === 'string' ? args.mandate.trim() : '';
    if (!title || title.length > 120) throw new Error('任务标题需在 1 ~ 120 字符之间');
    if (!mandate) throw new Error('请填写明确的 mandate（任务目标与边界）');
    const rawPriority = typeof args.priority === 'string' ? args.priority : 'medium';
    const priority: TaskPriority = VALID_TASK_PRIORITIES.includes(rawPriority as TaskPriority)
      ? (rawPriority as TaskPriority)
      : 'medium';
    const dueAt = typeof args.dueAt === 'string' && args.dueAt.trim() ? args.dueAt.trim() : null;

    const created = sessionStore.createTask({
      title,
      mandate: mandate.slice(0, 2000),
      kind: 'agent',
      triggerSource: 'router_chat',
      priority,
      dueAt,
      sourceSessionId: ctx.sessionId,
      assigneeAgentId: ctx.agentId ?? 'dabai',
    });

    if (!onDispatchTask) {
      notifyChanged();
      return `已创建后台任务 [${created.id}]：${created.title}（等待调度器启动）`;
    }

    const dispatched = onDispatchTask(created.id);
    return `已建单 [${dispatched.id}] 并派发独立后台 Worker（${dispatched.workerSessionId}）异步执行：${dispatched.title}。完成后结果摘要会自动回写到任务控制台并通知用户。`;
  },
};

export const updateTaskTool: AgentTool = {
  name: 'update_task',
  title: '更新/完成任务',
  category: 'tasks',
  riskTier: 'L1',
  description: '勾选完成、重新打开或修改某条待办任务（支持传任务 id 或标题关键词匹配）',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '任务 ID（如 t-1234abcd）；若未知可传 matchTitle' },
      matchTitle: { type: 'string', description: '按标题关键词模糊匹配待办任务' },
      status: {
        type: 'string',
        enum: ['todo', 'done'],
        description: '目标状态：done（已完成）或 todo（待办）',
      },
      title: { type: 'string', description: '可选：修改后的标题' },
      notes: { type: 'string', description: '可选：修改后的备注' },
      priority: { type: 'string', enum: ['low', 'medium', 'high'], description: '可选：修改优先级' },
      dueAt: { type: 'string', description: '可选：修改截止时间（传空字符串清空）' },
    },
    additionalProperties: false,
  },
  async execute(args) {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const matchTitle = typeof args.matchTitle === 'string' ? args.matchTitle.trim() : '';
    const target = id
      ? sessionStore.getTask(id)
      : matchTitle
        ? sessionStore.findTaskByTitle(matchTitle)
        : null;
    if (!target) {
      return `未找到对应的待办任务（${id || matchTitle || '缺少 id / matchTitle'}）。`;
    }

    const status =
      typeof args.status === 'string' && VALID_TASK_STATUSES.includes(args.status as TaskStatus)
        ? (args.status as TaskStatus)
        : undefined;
    const priority =
      typeof args.priority === 'string' && VALID_TASK_PRIORITIES.includes(args.priority as TaskPriority)
        ? (args.priority as TaskPriority)
        : undefined;
    const patch: UpdateTaskRequest = {
      title: typeof args.title === 'string' ? args.title : undefined,
      notes: typeof args.notes === 'string' ? args.notes : undefined,
      status,
      priority,
      dueAt: typeof args.dueAt === 'string' ? args.dueAt : undefined,
    };
    const updated = onUpdateTask ? onUpdateTask(target.id, patch) : sessionStore.updateTask(target.id, patch);
    if (!onUpdateTask) notifyChanged();
    if (!updated) return '任务更新失败';
    return `已更新任务 [${updated.id}]：${updated.title}（状态：${STATUS_LABEL[updated.status]}）`;
  },
};

export const deleteTaskTool: AgentTool = {
  name: 'delete_task',
  title: '删除任务',
  category: 'tasks',
  riskTier: 'L1',
  description: '删除指定的任务工单（传任务 id）',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '要删除的任务 ID' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  async execute(args) {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('缺少任务 id');
    const deleted = onDeleteTask ? onDeleteTask(id) : sessionStore.deleteTask(id);
    if (!deleted) return `未找到任务 ${id}`;
    if (!onDeleteTask) notifyChanged();
    return `已删除任务 ${id}`;
  },
};

export const taskTools: AgentTool[] = [
  listTasksTool,
  createTaskTool,
  dispatchTaskTool,
  updateTaskTool,
  deleteTaskTool,
];
