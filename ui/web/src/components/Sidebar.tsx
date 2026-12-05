import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  AlertCircle,
  Camera,
  Check,
  ChevronRight,
  ImagePlus,
  MessageSquare,
  Palette,
  Plus,
  RotateCcw,
  Settings,
  Sparkles,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  isCustomAvatarImage,
  type AgentProfile,
  type SessionSummary,
  type TaskItem,
} from "@dabai/shared";
import { compressAvatarImage, resolveDabaiAvatarSrc } from "../utils/avatar";
import { THEME_OPTIONS, type ThemeMode } from "../utils/theme";
import { AgentAvatar } from "./AgentAvatar";
import "./Sidebar.scss";

interface SidebarProps {
  agents: AgentProfile[];
  sessions: SessionSummary[];
  tasks: TaskItem[];
  theme: ThemeMode;
  activeId?: string;
  open: boolean;
  onClose: () => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onToggleTask: (task: TaskItem) => void;
  onQuickAddTask: (title: string, dispatchNow?: boolean) => Promise<void>;
  onOpenNewAgent: () => void;
  onEditAgent: (agent: AgentProfile) => void;
  onOpenSettings: () => void;
  dabaiAvatar?: string;
  onChangeDabaiAvatar?: (avatar: string) => Promise<void>;
  onChangeTheme: (mode: ThemeMode) => void;
}

function formatDueShort(dueAt?: string | null): { text: string; overdue?: boolean; today?: boolean } | null {
  if (!dueAt) return null;
  const datePart = dueAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return { text: dueAt.slice(0, 10) };
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tmrStr = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, "0")}-${String(tmr.getDate()).padStart(2, "0")}`;
  if (datePart < todayStr) return { text: "逾期", overdue: true };
  if (datePart === todayStr) return { text: "今天", today: true };
  if (datePart === tmrStr) return { text: "明天" };
  return { text: datePart.slice(5) };
}

function formatScheduleTag(agent: AgentProfile): string | null {
  const s = agent.schedule;
  if (!s?.enabled) return null;
  if (s.repeat === "interval") return `每 ${s.intervalMinutes || 60} 分钟`;
  return `${s.repeat === "weekdays" ? "工作日" : "每天"} ${s.time}`;
}

export function Sidebar({
  agents,
  sessions,
  tasks = [],
  theme,
  activeId,
  open,
  onClose,
  onCreate,
  onDelete,
  onToggleTask,
  onQuickAddTask,
  onOpenNewAgent,
  onEditAgent,
  onOpenSettings,
  dabaiAvatar,
  onChangeDabaiAvatar,
  onChangeTheme,
}: SidebarProps) {
  const navigate = useNavigate();
  const [addingTask, setAddingTask] = useState(false);
  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [submittingTask, setSubmittingTask] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const [avatarSaving, setAvatarSaving] = useState(false);
  const themeWrapRef = useRef<HTMLDivElement>(null);
  const avatarWrapRef = useRef<HTMLDivElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const hasCustomDabaiAvatar = isCustomAvatarImage(dabaiAvatar);
  const dabaiAvatarSrc = resolveDabaiAvatarSrc(dabaiAvatar);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!themeWrapRef.current?.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [themeMenuOpen]);

  useEffect(() => {
    if (!avatarMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!avatarWrapRef.current?.contains(e.target as Node)) {
        setAvatarMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [avatarMenuOpen]);

  const handleAvatarButtonClick = () => {
    if (!onChangeDabaiAvatar || avatarSaving) return;
    if (hasCustomDabaiAvatar) {
      setAvatarMenuOpen((v) => !v);
    } else {
      avatarInputRef.current?.click();
    }
  };

  const handleAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !onChangeDabaiAvatar) return;
    setAvatarMenuOpen(false);
    setAvatarSaving(true);
    try {
      const dataUrl = await compressAvatarImage(file);
      await onChangeDabaiAvatar(dataUrl);
    } catch {
      // 错误提示由上层统一展示
    } finally {
      setAvatarSaving(false);
    }
  };

  const handleResetDabaiAvatar = async () => {
    if (!onChangeDabaiAvatar || avatarSaving) return;
    setAvatarMenuOpen(false);
    setAvatarSaving(true);
    try {
      await onChangeDabaiAvatar("dabai");
    } catch {
      // 错误提示由上层统一展示
    } finally {
      setAvatarSaving(false);
    }
  };
  const customAgents = agents.filter((a) => !a.isDefault);
  // Super-Agent 三问优先级：未完成的全部活跃任务（需我拍板 -> 执行中 -> 异常 -> 待办）
  const activeTasks = tasks.filter((t) => t.status !== "done");
  const needsHumanTasksCount = activeTasks.filter((t) => t.status === "needs_human").length;
  const workingTasksCount = activeTasks.filter((t) => t.status === "working").length;
  const visibleTasks = activeTasks.slice(0, 6);
  // 去会话化：后台 Worker 会话收口到任务面板，不刷屏主聊天列表
  const dabaiSessions = sessions.filter(
    (s) => (!s.agentId || s.agentId === "dabai") && !s.isWorker,
  );
  const sessionStatusMap = new Map(sessions.map((s) => [s.id, s.status]));
  const runningCount = sessions.filter((s) => s.status === "running").length;
  const approvalCount = sessions.filter(
    (s) => s.status === "awaiting_approval",
  ).length;
  const leasePausedCount = sessions.filter(
    (s) => s.status === "waiting_screen_lease",
  ).length;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const handleSelect = (id: string) => {
    navigate(`/c/${id}`);
    onClose();
  };

  const handleOpenTasks = (taskId?: string) => {
    navigate(taskId ? `/tasks?task=${encodeURIComponent(taskId)}` : "/tasks");
    onClose();
  };

  const handleClickSidebarTask = (task: TaskItem) => {
    if ((task.status === "needs_human" || task.status === "working") && task.workerSessionId) {
      navigate(`/c/${task.workerSessionId}`);
      onClose();
      return;
    }
    handleOpenTasks(task.id);
  };

  const handleQuickTaskSubmit = async (dispatchNow = false) => {
    const title = quickTaskTitle.trim();
    if (!title || submittingTask) return;
    setSubmittingTask(true);
    try {
      await onQuickAddTask(title, dispatchNow);
      setQuickTaskTitle("");
      setAddingTask(false);
    } finally {
      setSubmittingTask(false);
    }
  };

  return (
    <>
      {open && (
        <div
          className="sidebar-backdrop"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside className={`sidebar${open ? " sidebar--open" : ""}`}>
        <div className="sidebar__header">
          <div className="sidebar__brand">
            <div className="sidebar__logo-wrap" ref={avatarWrapRef}>
              <button
                type="button"
                onClick={handleAvatarButtonClick}
                disabled={!onChangeDabaiAvatar || avatarSaving}
                className={`sidebar__logo-btn${avatarMenuOpen ? " is-open" : ""}${avatarSaving ? " is-saving" : ""}`}
                title={hasCustomDabaiAvatar ? "点击更换或恢复大白头像" : "点击更换大白头像"}
                aria-label="更换大白头像"
                aria-haspopup={hasCustomDabaiAvatar ? "menu" : undefined}
                aria-expanded={hasCustomDabaiAvatar ? avatarMenuOpen : undefined}
              >
                <img src={dabaiAvatarSrc} alt="Dabai" className="sidebar__logo" />
                {onChangeDabaiAvatar && (
                  <span className="sidebar__logo-overlay" aria-hidden="true">
                    <Camera size={13} />
                  </span>
                )}
              </button>
              {avatarMenuOpen && (
                <div className="sidebar__avatar-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="sidebar__avatar-item"
                    onClick={() => {
                      setAvatarMenuOpen(false);
                      avatarInputRef.current?.click();
                    }}
                  >
                    <ImagePlus size={13} />
                    <span>更换新头像</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sidebar__avatar-item"
                    onClick={() => void handleResetDabaiAvatar()}
                  >
                    <RotateCcw size={13} />
                    <span>恢复默认头像</span>
                  </button>
                </div>
              )}
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void handleAvatarFileChange(e)}
              />
            </div>
            <div className="sidebar__brand-text">
              <span className="sidebar__name">Dabai</span>
              <span className="sidebar__tag">个人助手</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="sidebar__close"
            aria-label="关闭侧边栏"
          >
            <X size={18} />
          </button>
        </div>

        <div className="sidebar__actions">
          <button type="button" onClick={onCreate} className="sidebar__new">
            <SquarePen size={15} />
            <span>和大白新聊</span>
          </button>
        </div>

        <nav className="sidebar__nav">
          {/* 专项助手分区 */}
          <div className="sidebar__section-head">
            <span>专项助手</span>
            <button
              type="button"
              onClick={onOpenNewAgent}
              className="sidebar__section-add"
              title="新建专项助手"
              aria-label="新建专项助手"
            >
              <Plus size={14} />
            </button>
          </div>

          {customAgents.length === 0 ? (
            <button
              type="button"
              onClick={onOpenNewAgent}
              className="sidebar__empty-role"
            >
              + 添加一个专项助手（如早 9 点提醒）
            </button>
          ) : (
            <div className="sidebar__group">
              {customAgents.map((agent) => {
                const sid = agent.sessionId;
                const active = Boolean(sid && sid === activeId);
                const roleStatus = sid ? sessionStatusMap.get(sid) : undefined;
                const isRunning = roleStatus === "running";
                const awaitingApproval = roleStatus === "awaiting_approval";
                const scheduleText = formatScheduleTag(agent);

                return (
                  <div
                    key={agent.id}
                    onClick={() => sid && handleSelect(sid)}
                    className={`sidebar__role${active ? " sidebar__role--active" : ""}`}
                  >
                    <AgentAvatar
                      avatar={agent.avatar}
                      name={agent.name}
                      size="sm"
                    />
                    <div className="sidebar__role-info">
                      <div className="sidebar__role-name">{agent.name}</div>
                      {scheduleText ? (
                        <div className="sidebar__role-sub">{scheduleText}</div>
                      ) : agent.tagline ? (
                        <div className="sidebar__role-sub">{agent.tagline}</div>
                      ) : null}
                    </div>
                    <div className="sidebar__role-right">
                      {isRunning ? (
                        <span
                          className="sidebar__running-dot"
                          title="后台运行中"
                        />
                      ) : awaitingApproval ? (
                        <span
                          className="sidebar__approval-badge"
                          title="有待审批的高危操作"
                        >
                          待审
                        </span>
                      ) : agent.unreadCount > 0 ? (
                        <span className="sidebar__unread">
                          {agent.unreadCount}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditAgent(agent);
                        }}
                        className="sidebar__role-edit"
                        title="配置角色"
                        aria-label="配置角色"
                      >
                        <Settings size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 待办任务分区（Super-Agent 三问优先级：需我拍板 → 后台执行中 → 待办） */}
          <div className="sidebar__section-head sidebar__section-head--spaced">
            <button
              type="button"
              onClick={() => handleOpenTasks()}
              className="sidebar__section-link"
              title="打开任务控制台"
            >
              <span>待办任务</span>
              {activeTasks.length > 0 && (
                <span
                  className={`sidebar__section-count${needsHumanTasksCount > 0 ? " is-alert" : ""}`}
                >
                  {activeTasks.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setAddingTask((v) => !v)}
              className="sidebar__section-add"
              title="快速新建待办或派发后台任务"
              aria-label="快速新建待办或派发后台任务"
            >
              <Plus size={14} />
            </button>
          </div>

          {addingTask && (
            <form
              className="sidebar__quick-task"
              onSubmit={(e) => {
                e.preventDefault();
                void handleQuickTaskSubmit(false);
              }}
            >
              <input
                type="text"
                value={quickTaskTitle}
                onChange={(e) => setQuickTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAddingTask(false);
                    setQuickTaskTitle("");
                  }
                }}
                placeholder="输入待办，回车保存..."
                autoFocus
                disabled={submittingTask}
              />
              <button
                type="button"
                disabled={!quickTaskTitle.trim() || submittingTask}
                onClick={() => void handleQuickTaskSubmit(true)}
                className="sidebar__quick-dispatch"
                title="直接派给大白后台 Worker 异步执行"
              >
                <Sparkles size={11} /> 派后台
              </button>
            </form>
          )}

          {visibleTasks.length === 0 ? (
            !addingTask && (
              <button
                type="button"
                onClick={() => setAddingTask(true)}
                className="sidebar__empty-role"
              >
                + 记一条待办或派给后台执行
              </button>
            )
          ) : (
            <div className="sidebar__group">
              {visibleTasks.map((task) => {
                const due = formatDueShort(task.dueAt);
                const isNeedsHuman = task.status === "needs_human";
                const isWorking = task.status === "working";
                const isFailed = task.status === "failed";
                return (
                  <div
                    key={task.id}
                    onClick={() => handleClickSidebarTask(task)}
                    className={`sidebar__task${isNeedsHuman ? " sidebar__task--attention" : ""}`}
                    title={task.attentionReason || task.title}
                  >
                    {isNeedsHuman ? (
                      <span className="sidebar__approval-dot" title="需你拍板处理" />
                    ) : isWorking ? (
                      <span className="sidebar__running-dot" title="后台 Worker 执行中" />
                    ) : isFailed ? (
                      <AlertCircle size={13} className="sidebar__task-fail-icon" />
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleTask(task);
                        }}
                        className={`sidebar__task-check${task.priority === "high" ? " sidebar__task-check--high" : ""}`}
                        title="标记完成"
                        aria-label={`完成 ${task.title}`}
                      >
                        <Check size={10} strokeWidth={3} />
                      </button>
                    )}
                    <span className="sidebar__task-title">{task.title}</span>
                    {isNeedsHuman ? (
                      <span className="sidebar__task-pill sidebar__task-pill--alert">需拍板</span>
                    ) : isWorking ? (
                      <span className="sidebar__task-pill sidebar__task-pill--working">执行中</span>
                    ) : isFailed ? (
                      <span className="sidebar__task-pill sidebar__task-pill--fail">异常</span>
                    ) : (
                      due && (
                        <span
                          className={`sidebar__task-due${due.overdue ? " is-overdue" : due.today ? " is-today" : ""}`}
                        >
                          {due.text}
                        </span>
                      )
                    )}
                  </div>
                );
              })}
              {activeTasks.length > visibleTasks.length && (
                <button
                  type="button"
                  onClick={() => handleOpenTasks()}
                  className="sidebar__task-more"
                >
                  <span>查看全部 {activeTasks.length} 项任务</span>
                  <ChevronRight size={12} />
                </button>
              )}
            </div>
          )}

          {/* 主力大白对话分区 */}
          <div className="sidebar__section-head sidebar__section-head--spaced">
            <span>大白对话</span>
          </div>

          <div className="sidebar__group">
            {dabaiSessions.map((session) => {
              const active = session.id === activeId;
              const isRunning = session.status === "running";
              const awaitingApproval = session.status === "awaiting_approval";
              const leasePaused = session.status === "waiting_screen_lease";
              return (
                <div
                  key={session.id}
                  onClick={() => handleSelect(session.id)}
                  className={`sidebar__item${active ? " sidebar__item--active" : ""}`}
                >
                  <div className="sidebar__label">
                    {isRunning ? (
                      <span
                        className="sidebar__running-dot"
                        title="后台运行中"
                      />
                    ) : awaitingApproval || leasePaused ? (
                      <span
                        className="sidebar__approval-dot"
                        title={leasePaused ? "屏幕操控已暂停" : "有待审批操作"}
                      />
                    ) : (
                      <MessageSquare size={14} className="sidebar__item-icon" />
                    )}
                    <span>{session.title}</span>
                  </div>
                  {dabaiSessions.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(session.id);
                      }}
                      className="sidebar__delete"
                      title="删除对话"
                      aria-label="删除对话"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </nav>

        <div className="sidebar__footer">
          <div className="sidebar__status-card">
            <div className="sidebar__status-left">
              <span
                className={`sidebar__status-dot${runningCount > 0 || approvalCount > 0 || leasePausedCount > 0 || needsHumanTasksCount > 0 || workingTasksCount > 0 ? " sidebar__status-dot--busy" : ""}`}
              />
              <span className="sidebar__status-text">
                {approvalCount > 0 || needsHumanTasksCount > 0
                  ? `${Math.max(approvalCount, needsHumanTasksCount)} 项需你拍板处理`
                  : leasePausedCount > 0
                    ? "桌面操控已暂停待归还"
                    : workingTasksCount > 0
                      ? `${workingTasksCount} 个后台 Worker 运行中`
                      : runningCount > 0
                        ? `正在处理 ${runningCount} 个任务`
                        : "Dabai 已就绪"}
              </span>
            </div>
            <div className="sidebar__status-right">
              <span className="sidebar__status-count">
                {customAgents.length} 角色
              </span>
              <div ref={themeWrapRef} className="sidebar__theme-wrap">
                <button
                  type="button"
                  onClick={() => setThemeMenuOpen((v) => !v)}
                  className={`sidebar__settings-btn${themeMenuOpen ? " is-active" : ""}`}
                  title="切换界面配色"
                  aria-label="切换界面配色"
                >
                  <Palette size={14} />
                </button>
                {themeMenuOpen && (
                  <div className="sidebar__theme-menu" role="menu">
                    {THEME_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={theme === opt.id}
                        onClick={() => {
                          onChangeTheme(opt.id);
                          setThemeMenuOpen(false);
                        }}
                        className={`sidebar__theme-item${theme === opt.id ? " is-active" : ""}`}
                      >
                        <span className="sidebar__theme-swatch">
                          <span style={{ background: opt.canvas }} />
                          <span style={{ background: opt.accent }} />
                        </span>
                        <span className="sidebar__theme-label">{opt.label}</span>
                        {theme === opt.id && <Check size={12} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  onOpenSettings();
                  onClose();
                }}
                className="sidebar__settings-btn"
                title="模型与接口设置"
                aria-label="模型与接口设置"
              >
                <Settings size={14} />
              </button>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
