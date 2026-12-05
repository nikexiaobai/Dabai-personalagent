import { useMemo, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Edit3,
  Flag,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { CreateTaskRequest, TaskItem, TaskPriority, UpdateTaskRequest } from '@dabai/shared';
import './TasksPage.scss';

interface TasksPageProps {
  tasks: TaskItem[];
  onCreate: (req: CreateTaskRequest) => Promise<void>;
  onUpdate: (id: string, req: UpdateTaskRequest) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClearCompleted: () => Promise<void>;
  onAskDabai: (task: TaskItem) => Promise<void>;
}

type TaskFilter = 'todo' | 'done' | 'all';

const PRIORITY_META: Record<TaskPriority, { label: string; cls: string }> = {
  high: { label: '重要', cls: 'is-high' },
  medium: { label: '普通', cls: 'is-medium' },
  low: { label: '低', cls: 'is-low' },
};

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

export function TasksPage({
  tasks,
  onCreate,
  onUpdate,
  onDelete,
  onClearCompleted,
  onAskDabai,
}: TasksPageProps) {
  const [filter, setFilter] = useState<TaskFilter>('todo');
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueAt, setDueAt] = useState('');
  const [showMoreCreate, setShowMoreCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium');
  const [editDueAt, setEditDueAt] = useState('');

  const todoCount = useMemo(() => tasks.filter((t) => t.status === 'todo').length, [tasks]);
  const doneCount = useMemo(() => tasks.filter((t) => t.status === 'done').length, [tasks]);

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filter !== 'all' && t.status !== filter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.notes?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [tasks, filter, query]);

  const handleCreate = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        title: trimmed,
        notes: notes.trim() || undefined,
        priority,
        dueAt: dueAt.trim() || null,
      });
      setTitle('');
      setNotes('');
      setPriority('medium');
      setDueAt('');
      setShowMoreCreate(false);
      if (filter === 'done') setFilter('todo');
    } catch (e) {
      setError(e instanceof Error ? e.message : '添加任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (task: TaskItem) => {
    setEditingId(task.id);
    setEditTitle(task.title);
    setEditNotes(task.notes ?? '');
    setEditPriority(task.priority);
    setEditDueAt(task.dueAt?.slice(0, 10) ?? '');
  };

  const saveEdit = async () => {
    if (!editingId || !editTitle.trim()) return;
    try {
      setError(null);
      await onUpdate(editingId, {
        title: editTitle.trim(),
        notes: editNotes.trim(),
        priority: editPriority,
        dueAt: editDueAt.trim() || null,
      });
      setEditingId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    }
  };

  return (
    <main className="tasks-page">
      <div className="tasks-page__inner">
        <div className="tasks-page__head">
          <div>
            <h1>待办任务</h1>
            <p>随手记下待办，也可以直接在对话里对大白说「帮我记个任务」或「把某项勾掉」，两边实时同步。</p>
          </div>
          <div className="tasks-page__stats">
            <span className="tasks-page__stat tasks-page__stat--todo">{todoCount} 项待办</span>
            <span className="tasks-page__stat">{doneCount} 项已完成</span>
          </div>
        </div>

        {error && <div className="tasks-page__error">{error}</div>}

        <form
          className="tasks-page__composer"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
        >
          <div className="tasks-page__composer-main">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="新增一条待办任务，回车即可保存..."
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
                onClick={() => setShowMoreCreate((v) => !v)}
                className={`tasks-page__ghost-btn${showMoreCreate ? ' is-active' : ''}`}
              >
                备注
              </button>
              <button
                type="submit"
                disabled={!title.trim() || submitting}
                className="tasks-page__primary-btn"
              >
                <Plus size={14} /> 添加任务
              </button>
            </div>
          </div>

          {showMoreCreate && (
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="可选：补充背景说明、链接或执行要点..."
              className="tasks-page__composer-notes"
            />
          )}
        </form>

        <div className="tasks-page__toolbar">
          <div className="tasks-page__filters">
            <button
              type="button"
              onClick={() => setFilter('todo')}
              className={filter === 'todo' ? 'is-active' : ''}
            >
              待办 ({todoCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter('done')}
              className={filter === 'done' ? 'is-active' : ''}
            >
              已完成 ({doneCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={filter === 'all' ? 'is-active' : ''}
            >
              全部 ({tasks.length})
            </button>
          </div>

          <div className="tasks-page__toolbar-right">
            <div className="tasks-page__search">
              <Search size={14} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索待办标题或备注..."
              />
            </div>
            {doneCount > 0 && (
              <button
                type="button"
                onClick={() => void onClearCompleted()}
                className="tasks-page__ghost-btn"
                title="清空所有已完成的任务"
              >
                清理已完成
              </button>
            )}
          </div>
        </div>

        {visibleTasks.length === 0 ? (
          <div className="tasks-page__empty">
            <CheckCircle2 size={28} />
            <div>
              {query.trim()
                ? '没有匹配该关键词的任务'
                : filter === 'done'
                  ? '还没有已完成的任务'
                  : '当前没有待办任务，轻松一下，或在上方记一条新任务'}
            </div>
          </div>
        ) : (
          <div className="tasks-page__list">
            {visibleTasks.map((task) => {
              const isDone = task.status === 'done';
              const isEditing = editingId === task.id;
              const due = formatDueBadge(task.dueAt);
              const pri = PRIORITY_META[task.priority];

              if (isEditing) {
                return (
                  <div key={task.id} className="tasks-page__card tasks-page__card--editing">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="tasks-page__edit-input"
                      autoFocus
                    />
                    <textarea
                      rows={2}
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      placeholder="补充备注..."
                      className="tasks-page__edit-notes"
                    />
                    <div className="tasks-page__edit-foot">
                      <div className="tasks-page__edit-meta">
                        <select
                          value={editPriority}
                          onChange={(e) => setEditPriority(e.target.value as TaskPriority)}
                          className="tasks-page__select"
                        >
                          <option value="high">重要</option>
                          <option value="medium">普通</option>
                          <option value="low">低优先级</option>
                        </select>
                        <input
                          type="date"
                          value={editDueAt}
                          onChange={(e) => setEditDueAt(e.target.value)}
                          className="tasks-page__date"
                        />
                      </div>
                      <div className="tasks-page__edit-actions">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="tasks-page__ghost-btn"
                        >
                          <X size={13} /> 取消
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveEdit()}
                          disabled={!editTitle.trim()}
                          className="tasks-page__primary-btn"
                        >
                          <Check size={13} /> 保存
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={task.id}
                  className={`tasks-page__card${isDone ? ' is-done' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdate(task.id, { status: isDone ? 'todo' : 'done' })
                    }
                    className={`tasks-page__check${isDone ? ' is-checked' : ''}${task.priority === 'high' && !isDone ? ' is-high' : ''}`}
                    aria-label={isDone ? '标为未完成' : '标为已完成'}
                  >
                    <Check size={12} strokeWidth={3} />
                  </button>

                  <div className="tasks-page__card-body">
                    <div className="tasks-page__card-top">
                      <span className="tasks-page__card-title">{task.title}</span>
                      <div className="tasks-page__badges">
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
                    {task.notes && <p className="tasks-page__card-notes">{task.notes}</p>}
                  </div>

                  <div className="tasks-page__card-actions">
                    {!isDone && (
                      <button
                        type="button"
                        onClick={() => void onAskDabai(task)}
                        className="tasks-page__ask-btn"
                        title="在对话中让大白协助推进此任务"
                      >
                        <Sparkles size={12} /> 让大白处理
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startEdit(task)}
                      className="tasks-page__icon-btn"
                      title="编辑任务"
                      aria-label="编辑任务"
                    >
                      <Edit3 size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDelete(task.id)}
                      className="tasks-page__icon-btn tasks-page__icon-btn--danger"
                      title="删除任务"
                      aria-label="删除任务"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
