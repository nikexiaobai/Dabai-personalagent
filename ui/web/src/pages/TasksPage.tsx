import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  FileText,
  Flag,
  ListTodo,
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
  UpdateTaskRequest,
} from '@dabai/shared';
import { MarkdownContent } from '../components/MarkdownContent';
import {
  type TaskFilter,
  PRIORITY_OPTIONS,
  PRIORITY_META,
  STATUS_META,
  SOURCE_LABEL,
  SAMPLE_TASKS,
  getQuickDates,
  formatDueBadge,
  formatTimeShort,
} from './tasks/taskMeta';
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
  const [openMenu, setOpenMenu] = useState<'priority' | 'date' | null>(null);
  const [submitting, setSubmitting] = useState<'todo' | 'dispatch' | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const composerRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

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
    return visibleTasks[0] ?? null;
  }, [selectedId, tasks, visibleTasks]);

  const quickDates = useMemo(() => getQuickDates(), []);
  const duePreview = formatDueBadge(dueAt);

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
    setOpenMenu(null);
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

  const showUnifiedEmpty = tasks.length === 0 || (visibleTasks.length === 0 && !selectedTask);

  return (
    <main className="tasks-page">
      <div className="tasks-page__inner">
        <div className="tasks-page__head">
          <div>
            <h1>待办与任务</h1>
            <p>记录个人待办，或把耗时事项交给大白在后台并行处理，需要你拍板的事会自动置顶。</p>
          </div>
          <div className="tasks-page__health-pills">
            {counts.needsHuman > 0 && (
              <button
                type="button"
                onClick={() => setFilter('needs_human')}
                className="tasks-page__stat tasks-page__stat--alert"
              >
                <AlertTriangle size={12} /> {counts.needsHuman} 项需你确认
              </button>
            )}
            <button
              type="button"
              onClick={() => setFilter('working')}
              className={`tasks-page__stat${counts.working > 0 ? ' tasks-page__stat--working' : ''}`}
            >
              {counts.working > 0 && <span className="tasks-page__pulse-dot" />}
              {counts.working} 项后台执行中
            </button>
            <span className="tasks-page__stat">{counts.todo} 项待办</span>
          </div>
        </div>

        {error && <div className="tasks-page__error">{error}</div>}

        {/* 双层舒展式新建任务卡片 */}
        <form
          ref={composerRef}
          className="tasks-page__composer"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate(false);
          }}
        >
          <div className="tasks-page__composer-top">
            <input
              ref={inputRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入待办事项，或写下要大白在后台帮你处理的任务..."
              className="tasks-page__composer-input"
              maxLength={120}
            />
            {showMandateInput && (
              <textarea
                rows={2}
                value={mandate}
                onChange={(e) => setMandate(e.target.value)}
                placeholder="补充具体要求、期望交付形式或注意事项（可选）..."
                className="tasks-page__composer-notes"
              />
            )}
          </div>

          <div className="tasks-page__composer-bar">
            <div className="tasks-page__composer-meta">
              {/* 自定义优先级弹出选择器 */}
              <div className="tasks-page__popover-wrap">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'priority' ? null : 'priority'))}
                  className={`tasks-page__meta-pill ${PRIORITY_META[priority].cls}${openMenu === 'priority' ? ' is-open' : ''}`}
                >
                  <Flag size={12} />
                  <span>{PRIORITY_META[priority].label}</span>
                  <ChevronDown size={12} className="tasks-page__pill-chevron" />
                </button>
                {openMenu === 'priority' && (
                  <div className="tasks-page__popover tasks-page__popover--priority">
                    {PRIORITY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setPriority(opt.value);
                          setOpenMenu(null);
                        }}
                        className={`tasks-page__popover-item${priority === opt.value ? ' is-selected' : ''}`}
                      >
                        <span className={`tasks-page__pri-dot ${opt.cls}`} />
                        <span className="tasks-page__popover-copy">
                          <strong>{opt.label}</strong>
                          <small>{opt.desc}</small>
                        </span>
                        {priority === opt.value && <Check size={13} className="tasks-page__popover-check" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 自定义截止日期弹出选择器 */}
              <div className="tasks-page__popover-wrap">
                <div className={`tasks-page__date-pill-group${dueAt ? ' has-value' : ''}`}>
                  <button
                    type="button"
                    onClick={() => setOpenMenu((m) => (m === 'date' ? null : 'date'))}
                    className={`tasks-page__meta-pill${dueAt ? ' is-active' : ''}${openMenu === 'date' ? ' is-open' : ''}`}
                  >
                    <Calendar size={12} />
                    <span>{duePreview ? duePreview.text : '截止日期'}</span>
                    <ChevronDown size={12} className="tasks-page__pill-chevron" />
                  </button>
                  {dueAt && (
                    <button
                      type="button"
                      onClick={() => setDueAt('')}
                      className="tasks-page__meta-clear"
                      aria-label="清除截止日期"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

                {openMenu === 'date' && (
                  <div className="tasks-page__popover tasks-page__popover--date">
                    <div className="tasks-page__quick-dates">
                      {quickDates.map((qd) => (
                        <button
                          key={qd.label}
                          type="button"
                          onClick={() => {
                            setDueAt(qd.value);
                            setOpenMenu(null);
                          }}
                          className={`tasks-page__popover-item${dueAt === qd.value ? ' is-selected' : ''}`}
                        >
                          <span className="tasks-page__popover-copy">
                            <strong>{qd.label}</strong>
                          </span>
                          <span className="tasks-page__popover-sub">{qd.sub}</span>
                        </button>
                      ))}
                    </div>
                    <div className="tasks-page__custom-date-wrap">
                      <label>自定义日期</label>
                      <input
                        type="date"
                        value={dueAt}
                        onChange={(e) => {
                          setDueAt(e.target.value);
                          if (e.target.value) setOpenMenu(null);
                        }}
                        className="tasks-page__custom-date-input"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 补充说明开关 */}
              <button
                type="button"
                onClick={() => setShowMandateInput((v) => !v)}
                className={`tasks-page__meta-pill${showMandateInput || mandate.trim() ? ' is-active' : ''}`}
              >
                <FileText size={12} />
                <span>{mandate.trim() ? '已填说明' : '补充说明'}</span>
              </button>
            </div>

            <div className="tasks-page__composer-actions">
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
                title="交由大白在后台异步执行，不打断当前对话"
              >
                <Sparkles size={13} /> {submitting === 'dispatch' ? '派发中...' : '派给大白执行'}
              </button>
            </div>
          </div>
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
              需拍板 ({counts.needsHuman + counts.failed})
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
            <label className="tasks-page__search">
              <Search size={14} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索任务或交付摘要..."
              />
            </label>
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

        {showUnifiedEmpty ? (
          <section className="tasks-page__empty-hero">
            <div className="tasks-page__empty-icon">
              {query.trim() ? <Search size={22} /> : <ListTodo size={22} />}
            </div>
            <h2>
              {query.trim()
                ? '没有匹配该关键词的任务'
                : filter === 'needs_human'
                  ? '暂无需要你拍板的事项'
                  : filter === 'working'
                    ? '当前没有后台执行中的任务'
                    : filter === 'done'
                      ? '还没有已完成的任务'
                      : '当前清单很清爽'}
            </h2>
            <p>
              {query.trim()
                ? '换个关键词试试，或清空搜索框查看全部任务。'
                : '在上方输入框记一条待办，或直接点「派给大白执行」让大白在后台异步完成并汇报结果。'}
            </p>
            {!query.trim() && tasks.length === 0 && (
              <div className="tasks-page__sample-row">
                {SAMPLE_TASKS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => {
                      setTitle(s.label);
                      inputRef.current?.focus();
                    }}
                    className="tasks-page__sample-chip"
                  >
                    <Sparkles size={11} />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : (
          <div className="tasks-page__split">
            <div className="tasks-page__list">
              {visibleTasks.length === 0 ? (
                <div className="tasks-page__empty">
                  <CheckCircle2 size={22} />
                  <span>当前筛选下暂无任务</span>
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
                          <span className="tasks-page__status-icon is-working" title="后台执行中">
                            <Loader2 size={14} className="tasks-page__spin" />
                          </span>
                        ) : task.status === 'needs_human' ? (
                          <span className="tasks-page__status-icon is-needs-human" title="需你确认">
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
                            <Bot size={10} /> {task.kind === 'agent' ? '后台任务' : '个人待办'}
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

            {/* 右侧：任务详情与全链路进度 */}
            <section className="tasks-page__detail">
              {!selectedTask ? (
                <div className="tasks-page__detail-empty">
                  <ListTodo size={22} />
                  <span>选择左侧任意任务查看详情、交付结果与执行进度</span>
                </div>
              ) : editing ? (
                <div className="tasks-page__edit-panel">
                  <div className="tasks-page__detail-head">
                    <h2>编辑任务</h2>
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
                      <div className="tasks-page__pri-seg">
                        {PRIORITY_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setEditPriority(opt.value)}
                            className={`tasks-page__pri-seg-btn${editPriority === opt.value ? ' is-active' : ''}`}
                          >
                            <span className={`tasks-page__pri-dot ${opt.cls}`} />
                            {opt.label}
                          </button>
                        ))}
                      </div>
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
                    <label>任务说明与要求</label>
                    <textarea
                      rows={4}
                      value={editMandate}
                      onChange={(e) => setEditMandate(e.target.value)}
                      placeholder="描述任务目标、期望产出或注意事项..."
                    />
                  </div>
                  <div className="tasks-page__field">
                    <label>个人备注</label>
                    <textarea
                      rows={3}
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      placeholder="补充个人备忘信息..."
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

                  <div className="tasks-page__detail-cta-bar">
                    {selectedTask.status === 'needs_human' && selectedTask.workerSessionId && (
                      <button
                        type="button"
                        onClick={() => onOpenSession(selectedTask.workerSessionId!)}
                        className="tasks-page__primary-btn tasks-page__primary-btn--alert"
                      >
                        <AlertTriangle size={13} /> 立即前往确认 <ArrowUpRight size={13} />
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
                            <Bot size={13} /> 查看执行现场 <ArrowUpRight size={13} />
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
                            ? '重新派给大白执行'
                            : '派给大白执行'}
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
                            {selectedTask.status === 'needs_human' ? '等待你介入确认' : '后台执行遇到异常'}
                          </div>
                          <p>{selectedTask.attentionReason}</p>
                        </div>
                      </div>
                    )}

                  {(selectedTask.mandate || selectedTask.notes) && (
                    <div className="tasks-page__section">
                      <h3>任务说明与要求</h3>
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
                      <h3>大白交付摘要</h3>
                      <div className="tasks-page__result-box">
                        <MarkdownContent content={selectedTask.resultSummary} />
                      </div>
                    </div>
                  )}

                  <div className="tasks-page__section">
                    <h3>执行时间线</h3>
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
        )}
      </div>
    </main>
  );
}
