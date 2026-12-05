import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Flag,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CreateTaskRequest,
  TaskItem,
  TaskPriority,
  TaskStatus,
  UpdateTaskRequest,
} from '@dabai/shared';
import { MarkdownContent } from '../components/MarkdownContent';
import './TasksPage.scss';

interface TasksPageProps {
  tasks: TaskItem[];
  onCreate: (req: CreateTaskRequest) => Promise<TaskItem | void>;
  onUpdate: (id: string, req: UpdateTaskRequest) => Promise<void>;
  onDispatch: (id: string) => Promise<void>;
  onStop: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClearCompleted: () => Promise<void>;
  onOpenSession: (sessionId: string) => void;
}

type TaskFilter = 'active' | 'needs_human' | 'working' | 'todo' | 'done' | 'all';

const PRIORITY_META: Record<TaskPriority, { label: string; cls: string }> = {
  high: { label: '重要', cls: 'is-high' },
  medium: { label: '普通', cls: 'is-medium' },
  low: { label: '低', cls: 'is-low' },
};

const STATUS_META: Record<TaskStatus, { label: string; cls: string }> = {
  needs_human: { label: '需我拍板', cls: 'is-needs-human' },
  working: { label: '后台执行中', cls: 'is-working' },
  failed: { label: '执行异常', cls: 'is-failed' },
  todo: { label: '待办', cls: 'is-todo' },
  done: { label: '已完成', cls: 'is-done' },
};

const SOURCE_LABEL = {
  user_ui: '任务台创建',
  router_chat: '主对话派发',
  scheduled: '定时自动建单',
} as const;

function formatDueBadge(dueAt?: string | null): { text: string; tone?: 'overdue' | 'today' } | null {
  if (!dueAt) return null;
  const datePart = dueAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return { text: dueAt };
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tmrStr = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, '0')}-${String(tmr.getDate()).padStart(2, '0')}`;
  const timeSuffix = dueAt.length > 10 ? ` ${dueAt.slice(11, 16)}` : '';
  if (datePart < todayStr) return { text: `已逾期 · ${datePart.slice(5)}${timeSuffix}`, tone: 'overdue' };
  if (datePart === todayStr) return { text: `今天${timeSuffix}`, tone: 'today' };
  if (datePart === tmrStr) return { text: `明天${timeSuffix}` };
  return { text: `${datePart.slice(5)}${timeSuffix}` };
}

function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function TasksPage({
  tasks,
  onCreate,
  onUpdate,
  onDispatch,
  onStop,
  onDelete,
  onClearCompleted,
  onOpenSession,
}: TasksPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState<TaskFilter>('active');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => searchParams.get('task'));

  // 新建表单
  const [title, setTitle] = useState('');
  const [mandate, setMandate] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueAt, setDueAt] = useState('');
  const [showMandateInput, setShowMandateInput] = useState(false);
  const [submitting, setSubmitting] = useState<'todo' | 'dispatch' | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 编辑模式
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editMandate, setEditMandate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium');
  const [editDueAt, setEditDueAt] = useState('');

  useEffect(() => {
    const paramId = searchParams.get('task');
    if (paramId) {
      setSelectedId(paramId);
      const found = tasks.find((t) => t.id === paramId);
      if (found && found.status === 'done') setFilter('all');
    }
  }, [searchParams, tasks]);

  const counts = useMemo(() => {
    let needsHuman = 0;
    let working = 0;
    let todo = 0;
    let failed = 0;
    let done = 0;
    for (const t of tasks) {
      if (t.status === 'needs_human') needsHuman += 1;
      else if (t.status === 'working') working += 1;
      else if (t.status === 'failed') failed += 1;
      else if (t.status === 'todo') todo += 1;
      else done += 1;
    }
    return {
      needsHuman,
      working,
      todo,
      failed,
      done,
      active: needsHuman + working + failed + todo,
      all: tasks.length,
    };
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filter === 'active' && t.status === 'done') return false;
      if (filter === 'needs_human' && t.status !== 'needs_human' && t.status !== 'failed') return false;
      if (filter === 'working' && t.status !== 'working') return false;
      if (filter === 'todo' && t.status !== 'todo') return false;
      if (filter === 'done' && t.status !== 'done') return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.mandate?.toLowerCase().includes(q) ?? false) ||
        (t.notes?.toLowerCase().includes(q) ?? false) ||
        (t.resultSummary?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [tasks, filter, query]);

  const selectedTask = useMemo(() => {
    if (selectedId) {
      const exact = tasks.find((t) => t.id === selectedId);
      if (exact) return exact;
    }
    return visibleTasks[0] ?? tasks[0] ?? null;
  }, [selectedId, tasks, visibleTasks]);

  const selectTask = (task: TaskItem) => {
    setSelectedId(task.id);
    setEditing(false);
    setSearchParams({ task: task.id }, { replace: true });
  };

  const handleCreate = async (dispatchNow: boolean) => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(dispatchNow ? 'dispatch' : 'todo');
    setError(null);
    try {
      const created = await onCreate({
        title: trimmed,
        mandate: mandate.trim() || undefined,
        kind: dispatchNow ? 'agent' : 'manual',
        priority,
        dueAt: dueAt.trim() || null,
        dispatchNow,
      });
      setTitle('');
      setMandate('');
      setPriority('medium');
      setDueAt('');
      setShowMandateInput(false);
      if (filter === 'done') setFilter('active');
      if (created && created.id) {
        setSelectedId(created.id);
        setSearchParams({ task: created.id }, { replace: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建任务失败');
    } finally {
      setSubmitting(null);
    }
  };

  const runAction = async (taskId: string, fn: () => Promise<void>) => {
    if (busyTaskId) return;
    setBusyTaskId(taskId);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusyTaskId(null);
    }
  };

  const openEdit = (task: TaskItem) => {
    setEditTitle(task.title);
    setEditMandate(task.mandate ?? '');
    setEditNotes(task.notes ?? '');
    setEditPriority(task.priority);
    setEditDueAt(task.dueAt?.slice(0, 10) ?? '');
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!selectedTask || !editTitle.trim()) return;
    await runAction(selectedTask.id, async () => {
      await onUpdate(selectedTask.id, {
        title: editTitle.trim(),
        mandate: editMandate.trim(),
        notes: editNotes.trim(),
        priority: editPriority,
        dueAt: editDueAt.trim() || null,
      });
      setEditing(false);
    });
  };

  return (
    <main className="tasks-page">
      <div className="tasks-page__inner">
        <div className="tasks-page__head">
          <div>
            <h1>任务控制台</h1>
            <p>
              参考 DeepSeek Super-Agent Router / Worker 架构：主对话统筹派单，独立 Worker 后台并行执行，需你拍板的事自动置顶。
            </p>
          </div>
          <div className="tasks-page__health-pills">
            {counts.needsHuman > 0 && (
              <button
                type="button"
                onClick={() => setFilter('needs_human')}
                className="tasks-page__stat tasks-page__stat--alert"
              >
                <AlertTriangle size={12} /> {counts.needsHuman} 项需我拍板
              </button>
            )}
            <button
              type="button"
              onClick={() => setFilter('working')}
              className={`tasks-page__stat${counts.working > 0 ? ' tasks-page__stat--working' : ''}`}
            >
              {counts.working > 0 && <span className="tasks-page__pulse-dot" />}
              {counts.working} 个 Worker 运行中
            </button>
            <span className="tasks-page__stat">{counts.todo} 项待办</span>
          </div>
        </div>

        {error && <div className="tasks-page__error">{error}</div>}

        <form
          className="tasks-page__composer"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate(false);
          }}
        >
          <div className="tasks-page__composer-main">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入任务或待办（回车记为待办，或点击右侧直接派给大白后台执行）..."
              className="tasks-page__composer-input"
              maxLength={120}
            />
            <div className="tasks-page__composer-controls">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="tasks-page__select"
                aria-label="优先级"
              >
                <option value="high">重要</option>
                <option value="medium">普通</option>
                <option value="low">低优先级</option>
              </select>
              <input
                type="date"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
                className="tasks-page__date"
                aria-label="截止日期"
              />
              <button
                type="button"
                onClick={() => setShowMandateInput((v) => !v)}
                className={`tasks-page__ghost-btn${showMandateInput ? ' is-active' : ''}`}
              >
                目标边界
              </button>
              <button
                type="submit"
                disabled={!title.trim() || submitting !== null}
                className="tasks-page__ghost-btn"
              >
                <Plus size={13} /> {submitting === 'todo' ? '保存中...' : '记为待办'}
              </button>
              <button
                type="button"
                disabled={!title.trim() || submitting !== null}
                onClick={() => void handleCreate(true)}
                className="tasks-page__primary-btn"
                title="拉起独立后台 Worker 异步执行，不阻塞主对话"
              >
                <Sparkles size={13} /> {submitting === 'dispatch' ? '派发中...' : '派给大白后台执行'}
              </button>
            </div>
          </div>

          {showMandateInput && (
            <textarea
              rows={2}
              value={mandate}
              onChange={(e) => setMandate(e.target.value)}
              placeholder="可选 · 任务目标与执行边界（Mandate）：写清期望产出、约束条件或参考链接，交由后台 Worker 严格遵循..."
              className="tasks-page__composer-notes"
            />
          )}
        </form>

        <div className="tasks-page__toolbar">
          <div className="tasks-page__filters">
            <button
              type="button"
              onClick={() => setFilter('active')}
              className={filter === 'active' ? 'is-active' : ''}
            >
              进行中与待办 ({counts.active})
            </button>
            <button
              type="button"
              onClick={() => setFilter('needs_human')}
              className={filter === 'needs_human' ? 'is-active' : ''}
            >
              需拍板/异常 ({counts.needsHuman + counts.failed})
            </button>
            <button
              type="button"
              onClick={() => setFilter('working')}
              className={filter === 'working' ? 'is-active' : ''}
            >
              执行中 ({counts.working})
            </button>
            <button
              type="button"
              onClick={() => setFilter('todo')}
              className={filter === 'todo' ? 'is-active' : ''}
            >
              待办 ({counts.todo})
            </button>
            <button
              type="button"
              onClick={() => setFilter('done')}
              className={filter === 'done' ? 'is-active' : ''}
            >
              已完成 ({counts.done})
            </button>
          </div>

          <div className="tasks-page__toolbar-right">
            <div className="tasks-page__search">
              <Search size={14} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索任务、目标或交付摘要..."
              />
            </div>
            {counts.done > 0 && (
              <button
                type="button"
                onClick={() => void onClearCompleted()}
                className="tasks-page__ghost-btn"
              >
                清理已完成
              </button>
            )}
          </div>
        </div>

        <div className="tasks-page__split">
          <div className="tasks-page__list">
            {visibleTasks.length === 0 ? (
              <div className="tasks-page__empty">
                <CheckCircle2 size={26} />
                <div>
                  {query.trim()
                    ? '没有匹配该关键词的任务工单'
                    : filter === 'needs_human'
                      ? '太棒了，当前没有阻塞或需要你拍板的任务'
                      : filter === 'working'
                        ? '当前没有后台运行中的 Worker'
                        : filter === 'done'
                          ? '还没有已完成的任务'
                          : '当前暂无待办，可在上方新建或直接派给大白后台执行'}
                </div>
              </div>
            ) : (
              visibleTasks.map((task) => {
                const isSelected = selectedTask?.id === task.id;
                const isDone = task.status === 'done';
                const statusInfo = STATUS_META[task.status];
                const pri = PRIORITY_META[task.priority];
                const due = formatDueBadge(task.dueAt);

                return (
                  <div
                    key={task.id}
                    onClick={() => selectTask(task)}
                    className={`tasks-page__card${isSelected ? ' is-selected' : ''}${isDone ? ' is-done' : ''}${task.status === 'needs_human' ? ' is-attention' : ''}`}
                  >
                    <div className="tasks-page__card-lead">
                      {task.status === 'working' ? (
                        <span className="tasks-page__status-icon is-working" title="Worker 执行中">
                          <Loader2 size={14} className="tasks-page__spin" />
                        </span>
                      ) : task.status === 'needs_human' ? (
                        <span className="tasks-page__status-icon is-needs-human" title="需你拍板">
                          <AlertTriangle size={14} />
                        </span>
                      ) : task.status === 'failed' ? (
                        <span className="tasks-page__status-icon is-failed" title="执行异常">
                          <AlertTriangle size={14} />
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void runAction(task.id, () =>
                              onUpdate(task.id, { status: isDone ? 'todo' : 'done' }),
                            );
                          }}
                          className={`tasks-page__check${isDone ? ' is-checked' : ''}${task.priority === 'high' && !isDone ? ' is-high' : ''}`}
                          aria-label={isDone ? '标为待办' : '标为完成'}
                        >
                          <Check size={11} strokeWidth={3} />
                        </button>
                      )}
                    </div>

                    <div className="tasks-page__card-body">
                      <div className="tasks-page__card-top">
                        <span className="tasks-page__card-title">{task.title}</span>
                        <span className={`tasks-page__status-pill ${statusInfo.cls}`}>
                          {statusInfo.label}
                        </span>
                      </div>

                      {task.attentionReason && (task.status === 'needs_human' || task.status === 'failed') && (
                        <p className="tasks-page__card-alert">{task.attentionReason}</p>
                      )}

                      {!task.attentionReason && (task.resultSummary || task.mandate || task.notes) && (
                        <p className="tasks-page__card-excerpt">
                          {(task.resultSummary || task.mandate || task.notes || '').replace(/\s+/g, ' ')}
                        </p>
                      )}

                      <div className="tasks-page__card-meta">
                        <span className="tasks-page__badge">
                          <Bot size={10} /> {task.kind === 'agent' ? 'Worker 任务' : '个人待办'}
                        </span>
                        {task.priority !== 'medium' && (
                          <span className={`tasks-page__badge ${pri.cls}`}>
                            <Flag size={10} /> {pri.label}
                          </span>
                        )}
                        {due && (
                          <span
                            className={`tasks-page__badge${due.tone === 'overdue' && !isDone ? ' is-overdue' : due.tone === 'today' && !isDone ? ' is-today' : ''}`}
                          >
                            <Calendar size={10} /> {due.text}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* 右侧：任务工单详情与全链路轨迹（回答第三问：来龙去脉） */}
          <section className="tasks-page__detail">
            {!selectedTask ? (
              <div className="tasks-page__detail-empty">
                点击左侧任意任务，查看目标边界（Mandate）、Worker 交付结果与完整时间线轨迹。
              </div>
            ) : editing ? (
              <div className="tasks-page__edit-panel">
                <div className="tasks-page__detail-head">
                  <h2>编辑任务工单</h2>
                  <div className="tasks-page__detail-actions">
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="tasks-page__ghost-btn"
                    >
                      <X size={13} /> 取消
                    </button>
                    <button
                      type="button"
                      disabled={!editTitle.trim() || busyTaskId === selectedTask.id}
                      onClick={() => void saveEdit()}
                      className="tasks-page__primary-btn"
                    >
                      <Check size={13} /> 保存修改
                    </button>
                  </div>
                </div>
                <div className="tasks-page__field">
                  <label>任务标题</label>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                </div>
                <div className="tasks-page__field-row">
                  <div className="tasks-page__field">
                    <label>优先级</label>
                    <select
                      value={editPriority}
                      onChange={(e) => setEditPriority(e.target.value as TaskPriority)}
                    >
                      <option value="high">重要</option>
                      <option value="medium">普通</option>
                      <option value="low">低优先级</option>
                    </select>
                  </div>
                  <div className="tasks-page__field">
                    <label>截止日期</label>
                    <input
                      type="date"
                      value={editDueAt}
                      onChange={(e) => setEditDueAt(e.target.value)}
                    />
                  </div>
                </div>
                <div className="tasks-page__field">
                  <label>任务目标与执行边界（Mandate）</label>
                  <textarea
                    rows={4}
                    value={editMandate}
                    onChange={(e) => setEditMandate(e.target.value)}
                    placeholder="描述任务目标、验收标准、禁止触碰的边界..."
                  />
                </div>
                <div className="tasks-page__field">
                  <label>补充备注</label>
                  <textarea
                    rows={3}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="个人备忘信息..."
                  />
                </div>
              </div>
            ) : (
              <div key={selectedTask.id} className="tasks-page__detail-anim">
                <div className="tasks-page__detail-head">
                  <div className="tasks-page__detail-title-wrap">
                    <div className="tasks-page__detail-badges">
                      <span className={`tasks-page__status-pill ${STATUS_META[selectedTask.status].cls}`}>
                        {STATUS_META[selectedTask.status].label}
                      </span>
                      <span className="tasks-page__code-pill">{selectedTask.id}</span>
                      <span className="tasks-page__badge">
                        {SOURCE_LABEL[selectedTask.triggerSource]}
                      </span>
                    </div>
                    <h2>{selectedTask.title}</h2>
                  </div>
                  <div className="tasks-page__detail-actions">
                    <button
                      type="button"
                      onClick={() => openEdit(selectedTask)}
                      className="tasks-page__icon-btn"
                      title="编辑任务"
                    >
                      <Edit3 size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={busyTaskId === selectedTask.id}
                      onClick={() =>
                        void runAction(selectedTask.id, async () => {
                          await onDelete(selectedTask.id);
                          setSelectedId(null);
                        })
                      }
                      className="tasks-page__icon-btn tasks-page__icon-btn--danger"
                      title="删除任务"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>

                {/* 上下文感知的核心动作条 */}
                <div className="tasks-page__detail-cta-bar">
                  {selectedTask.status === 'needs_human' && selectedTask.workerSessionId && (
                    <button
                      type="button"
                      onClick={() => onOpenSession(selectedTask.workerSessionId!)}
                      className="tasks-page__primary-btn tasks-page__primary-btn--alert"
                    >
                      <AlertTriangle size={13} /> 立即前往拍板处理 <ArrowUpRight size={13} />
                    </button>
                  )}

                  {selectedTask.status === 'working' && (
                    <>
                      {selectedTask.workerSessionId && (
                        <button
                          type="button"
                          onClick={() => onOpenSession(selectedTask.workerSessionId!)}
                          className="tasks-page__primary-btn"
                        >
                          <Bot size={13} /> 查看 Worker 实时过程 <ArrowUpRight size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyTaskId === selectedTask.id}
                        onClick={() => void runAction(selectedTask.id, () => onStop(selectedTask.id))}
                        className="tasks-page__ghost-btn"
                      >
                        <Square size={12} /> 停止执行
                      </button>
                    </>
                  )}

                  {(selectedTask.status === 'todo' || selectedTask.status === 'failed') && (
                    <button
                      type="button"
                      disabled={busyTaskId === selectedTask.id}
                      onClick={() => void runAction(selectedTask.id, () => onDispatch(selectedTask.id))}
                      className="tasks-page__primary-btn"
                    >
                      {selectedTask.status === 'failed' ? <RotateCcw size={13} /> : <Play size={13} />}
                      {busyTaskId === selectedTask.id
                        ? '正在派发...'
                        : selectedTask.status === 'failed'
                          ? '重新派给 Worker 执行'
                          : '派给后台 Worker 执行'}
                    </button>
                  )}

                  {selectedTask.status !== 'working' && (
                    <button
                      type="button"
                      disabled={busyTaskId === selectedTask.id}
                      onClick={() =>
                        void runAction(selectedTask.id, () =>
                          onUpdate(selectedTask.id, {
                            status: selectedTask.status === 'done' ? 'todo' : 'done',
                          }),
                        )
                      }
                      className="tasks-page__ghost-btn"
                    >
                      <Check size={13} /> {selectedTask.status === 'done' ? '重新打开' : '标为已完成'}
                    </button>
                  )}

                  {selectedTask.workerSessionId &&
                    selectedTask.status !== 'working' &&
                    selectedTask.status !== 'needs_human' && (
                      <button
                        type="button"
                        onClick={() => onOpenSession(selectedTask.workerSessionId!)}
                        className="tasks-page__ghost-btn"
                      >
                        查看执行会话 <ArrowUpRight size={12} />
                      </button>
                    )}
                </div>

                {selectedTask.attentionReason &&
                  (selectedTask.status === 'needs_human' || selectedTask.status === 'failed') && (
                    <div className="tasks-page__attention-box">
                      <AlertTriangle size={15} />
                      <div>
                        <div className="tasks-page__attention-title">
                          {selectedTask.status === 'needs_human' ? '等待你介入拍板' : '后台执行遇到异常'}
                        </div>
                        <p>{selectedTask.attentionReason}</p>
                      </div>
                    </div>
                  )}

                {(selectedTask.mandate || selectedTask.notes) && (
                  <div className="tasks-page__section">
                    <h3>任务目标与边界（Mandate）</h3>
                    {selectedTask.mandate && (
                      <div className="tasks-page__mandate-box">{selectedTask.mandate}</div>
                    )}
                    {selectedTask.notes && (
                      <p className="tasks-page__notes-text">{selectedTask.notes}</p>
                    )}
                  </div>
                )}

                {selectedTask.resultSummary && (
                  <div className="tasks-page__section">
                    <h3>Worker 交付摘要</h3>
                    <div className="tasks-page__result-box">
                      <MarkdownContent content={selectedTask.resultSummary} />
                    </div>
                  </div>
                )}

                <div className="tasks-page__section">
                  <h3>全链路追踪时间线</h3>
                  <div className="tasks-page__timeline">
                    {selectedTask.timeline.map((ev, idx) => (
                      <div key={`${ev.at}-${idx}`} className="tasks-page__timeline-row">
                        <span className={`tasks-page__timeline-dot is-${ev.kind}`} />
                        <div className="tasks-page__timeline-content">
                          <div className="tasks-page__timeline-text">{ev.summary}</div>
                          <div className="tasks-page__timeline-time">
                            <Clock size={10} /> {formatTimeShort(ev.at)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
