/** 待办页的筛选、优先级/状态元数据与日期格式化工具 */
import type { TaskPriority, TaskStatus } from '@dabai/shared';

export type TaskFilter = 'active' | 'needs_human' | 'working' | 'todo' | 'done' | 'all';

export const PRIORITY_OPTIONS: Array<{ value: TaskPriority; label: string; desc: string; cls: string }> = [
  { value: 'high', label: '重要', desc: '优先置顶处理', cls: 'is-high' },
  { value: 'medium', label: '普通', desc: '按默认顺序安排', cls: 'is-medium' },
  { value: 'low', label: '低优先', desc: '空闲时再处理', cls: 'is-low' },
];

export const PRIORITY_META: Record<TaskPriority, { label: string; cls: string }> = {
  high: { label: '重要', cls: 'is-high' },
  medium: { label: '普通', cls: 'is-medium' },
  low: { label: '低优先', cls: 'is-low' },
};

export const STATUS_META: Record<TaskStatus, { label: string; cls: string }> = {
  needs_human: { label: '需你确认', cls: 'is-needs-human' },
  working: { label: '后台执行中', cls: 'is-working' },
  failed: { label: '执行异常', cls: 'is-failed' },
  todo: { label: '待办', cls: 'is-todo' },
  done: { label: '已完成', cls: 'is-done' },
};

export const SOURCE_LABEL = {
  user_ui: '任务页创建',
  router_chat: '对话派发',
  scheduled: '定时触发',
} as const;

export const SAMPLE_TASKS = [
  { label: '整理本周项目进展并生成简报', dispatch: true },
  { label: '核对本周个人待办并按轻重排序', dispatch: false },
  { label: '搜集近期热门开源 AI Agent 项目动态', dispatch: true },
];

function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getQuickDates(): Array<{ label: string; sub: string; value: string }> {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  const day = today.getDay(); // 0=周日, 1=周一 .. 5=周五, 6=周六
  const fmt = (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日`;

  const nextMon = new Date(today);
  const diffToMon = (8 - day) % 7 || 7;
  nextMon.setDate(today.getDate() + diffToMon);

  // 周一至周四：今天 → 明天 → 本周五 → 下周一（严格按时间先后排列）
  if (day >= 1 && day <= 4) {
    const thisFri = new Date(today);
    thisFri.setDate(today.getDate() + (5 - day));
    const list = [
      { label: '今天', sub: fmt(today), value: toDateStr(today) },
      { label: '明天', sub: fmt(tomorrow), value: toDateStr(tomorrow) },
    ];
    if (day < 4) {
      list.push({ label: '本周五', sub: fmt(thisFri), value: toDateStr(thisFri) });
    }
    list.push({ label: '下周一', sub: fmt(nextMon), value: toDateStr(nextMon) });
    return list;
  }

  // 周五、周六、周日：今天 → 明天 → 下周一 → 下周五（严格按时间先后排列）
  const nextFri = new Date(nextMon);
  nextFri.setDate(nextMon.getDate() + 4);
  const list = [
    { label: '今天', sub: fmt(today), value: toDateStr(today) },
    { label: '明天', sub: fmt(tomorrow), value: toDateStr(tomorrow) },
  ];
  if (toDateStr(nextMon) !== toDateStr(tomorrow)) {
    list.push({ label: '下周一', sub: fmt(nextMon), value: toDateStr(nextMon) });
  }
  list.push({ label: '下周五', sub: fmt(nextFri), value: toDateStr(nextFri) });
  return list;
}

export function formatDueBadge(dueAt?: string | null): { text: string; tone?: 'overdue' | 'today' } | null {
  if (!dueAt) return null;
  const datePart = dueAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return { text: dueAt };
  const now = new Date();
  const todayStr = toDateStr(now);
  const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tmrStr = toDateStr(tmr);
  const timeSuffix = dueAt.length > 10 ? ` ${dueAt.slice(11, 16)}` : '';
  if (datePart < todayStr) return { text: `已逾期 · ${datePart.slice(5)}${timeSuffix}`, tone: 'overdue' };
  if (datePart === todayStr) return { text: `今天${timeSuffix}`, tone: 'today' };
  if (datePart === tmrStr) return { text: `明天${timeSuffix}` };
  return { text: `${datePart.slice(5)}${timeSuffix}` };
}

export function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
