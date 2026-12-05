import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Bot, Brain, CheckSquare, MessageSquare, Wrench, X } from 'lucide-react';
import type {
  AgentProfile,
  CreateTaskRequest,
  PromptAttachmentInput,
  PromptMode,
  ScreenLeaseState,
  SessionDetail,
  SessionSummary,
  TaskItem,
  UpdateTaskRequest,
  UpsertAgentRequest,
} from '@dabai/shared';
import {
  UnauthorizedError,
  abortSession,
  clearCompletedTasks,
  createAgent,
  createSession,
  createTask,
  deleteAgent,
  deleteSession,
  deleteTask,
  dispatchTask,
  getOwnerToken,
  getScreenLease,
  listAgents,
  listSessions,
  listTasks,
  markAgentRead,
  preemptScreenLease,
  resolveApproval,
  resumeScreenLease,
  sendPrompt,
  setOwnerToken,
  stopTask,
  subscribeGlobalEvents,
  subscribeSession,
  triggerAgent,
  updateAgent,
  updateTask,
} from './api/chat';
import { AgentAvatar } from './components/AgentAvatar';
import { AgentModal } from './components/AgentModal';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { Sidebar } from './components/Sidebar';
import { TopNav, type TopNavTab } from './components/TopNav';
import { AgentsPage } from './pages/AgentsPage';
import { ChatView } from './pages/ChatView';
import { MemoryPage } from './pages/MemoryPage';
import { NotFound } from './pages/NotFound';
import { TasksPage } from './pages/TasksPage';
import { ToolsPage } from './pages/ToolsPage';
import { applyThemeMode, getInitialTheme, type ThemeMode } from './utils/theme';
import './App.scss';

interface ToastNotice {
  id: string;
  avatar: string;
  agentName: string;
  preview: string;
  sessionId: string;
}

export function App() {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [tokenInput, setTokenInput] = useState(() => getOwnerToken());
  const [notice, setNotice] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentProfile | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [toolsRefreshKey, setToolsRefreshKey] = useState(0);
  const [screenLease, setScreenLease] = useState<ScreenLeaseState | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const lastSessionIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };
  const navigate = useNavigate();
  const location = useLocation();

  const activeId = useMatch('/c/:sessionId')?.params.sessionId;
  if (activeId && !activeId.startsWith('worker-')) lastSessionIdRef.current = activeId;

  const activeTab =
    location.pathname === '/tasks'
      ? 'tasks'
      : location.pathname === '/agents'
        ? 'agents'
        : location.pathname === '/memory'
          ? 'memory'
          : location.pathname === '/tools'
            ? 'tools'
            : 'chat';

  const navTabs = useMemo<TopNavTab[]>(() => {
    const hasNeedsHuman = tasks.some((t) => t.status === 'needs_human');
    const hasWorking = tasks.some((t) => t.status === 'working');
    return [
      { key: 'chat', label: '对话', icon: <MessageSquare size={14} /> },
      {
        key: 'tasks',
        label: '任务',
        icon: <CheckSquare size={14} />,
        dot: hasNeedsHuman ? 'red' : hasWorking ? 'amber' : undefined,
      },
      { key: 'agents', label: '助手', icon: <Bot size={14} /> },
      { key: 'memory', label: '记忆', icon: <Brain size={14} /> },
      { key: 'tools', label: '工具', icon: <Wrench size={14} /> },
    ];
  }, [tasks]);

  const refreshAll = useCallback(async () => {
    const [agentList, sessionList, taskList, lease] = await Promise.all([
      listAgents(),
      listSessions(),
      listTasks().catch(() => [] as TaskItem[]),
      getScreenLease().catch(() => null),
    ]);
    const hasMainChat = sessionList.some((s) => !s.isWorker);
    const nextSessions = hasMainChat ? sessionList : [await createSession(), ...sessionList];
    setAgents(agentList);
    setSessions(nextSessions);
    setTasks(taskList);
    if (lease) setScreenLease(lease);
    return { agents: agentList, sessions: nextSessions, tasks: taskList };
  }, []);

  useEffect(() => {
    refreshAll()
      .then(() => {
        setAuthRequired(false);
        setError(null);
      })
      .catch((e) => {
        if (e instanceof UnauthorizedError) {
          setAuthRequired(true);
          setError(e.message);
        } else {
          setError(e instanceof Error ? e.message : '无法连接 brain 服务');
        }
      })
      .finally(() => setLoading(false));
  }, [refreshAll]);

  const handleSubmitToken = async () => {
    setOwnerToken(tokenInput);
    setLoading(true);
    try {
      await refreshAll();
      setAuthRequired(false);
      setError(null);
    } catch (e) {
      setAuthRequired(true);
      setError(e instanceof Error ? e.message : '令牌校验失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (authRequired) return;
    return subscribeGlobalEvents((ev) => {
      if (ev.type === 'screen_lease_changed') {
        setScreenLease(ev.lease);
        return;
      }
      if (ev.type === 'tasks_changed') {
        void listTasks().then(setTasks).catch(() => {});
        void listSessions().then(setSessions).catch(() => {});
        return;
      }
      void refreshAll().catch(() => {});
      if (ev.type === 'agent_notification') {
        const id = `${ev.agentId}-${ev.createdAt}`;
        setToast({
          id,
          avatar: ev.avatar,
          agentName: `${ev.agentName} 发来新提醒`,
          preview: ev.preview,
          sessionId: ev.sessionId,
        });
        setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 6500);
        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification(`${ev.agentName} 发来新提醒`, { body: ev.preview });
          n.onclick = () => {
            window.focus();
            navigate(`/c/${ev.sessionId}`);
          };
        }
      } else if (ev.type === 'approval_requested') {
        const id = `apr-${ev.approvalId}`;
        setToast({
          id,
          avatar: ev.avatar,
          agentName: `${ev.agentName} 等待你审批（L3）`,
          preview: ev.summary,
          sessionId: ev.sessionId,
        });
        setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 8000);
      }
    });
  }, [refreshAll, navigate]);

  useEffect(() => {
    if (!activeId) return;
    const boundAgent = agents.find((a) => a.sessionId === activeId && a.unreadCount > 0);
    if (!boundAgent) return;
    void markAgentRead(boundAgent.id).then(() => {
      setAgents((prev) => prev.map((a) => (a.id === boundAgent.id ? { ...a, unreadCount: 0 } : a)));
    });
  }, [activeId, agents]);

  useEffect(() => {
    if (!activeId || authRequired) {
      setActive(null);
      return;
    }

    return subscribeSession(activeId, (ev) => {
      if (ev.type === 'session') {
        setActive(ev.session);
        if (ev.session.screenLease) setScreenLease(ev.session.screenLease);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === ev.session.id
              ? { ...s, title: ev.session.title, status: ev.session.status, updatedAt: ev.session.updatedAt }
              : s,
          ),
        );
      } else if (ev.type === 'delta') {
        setActive((prev) =>
          prev && prev.id === ev.sessionId
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === ev.messageId ? { ...m, content: m.content + ev.text } : m,
                ),
              }
            : prev,
        );
      } else if (ev.type === 'error') {
        setError(ev.message);
      }
    });
  }, [activeId, authRequired]);

  useEffect(() => {
    if (activeTab === 'tasks') document.title = '任务 · Dabai';
    else if (activeTab === 'agents') document.title = '助手 · Dabai';
    else if (activeTab === 'memory') document.title = '记忆 · Dabai';
    else if (activeTab === 'tools') document.title = '工具 · Dabai';
    else document.title = active ? `${active.title} · Dabai` : 'Dabai · Personal Agent';
  }, [active, activeTab]);

  const handleSelectTab = (key: string) => {
    if (key === 'chat') {
      const targetId =
        lastSessionIdRef.current ??
        sessions.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker)?.id ??
        sessions.find((s) => !s.isWorker)?.id;
      navigate(targetId ? `/c/${targetId}` : '/');
    } else {
      navigate(`/${key}`);
    }
  };

  const handleOpenAgentChat = async (agent: AgentProfile) => {
    if (agent.unreadCount > 0) {
      await markAgentRead(agent.id);
    }
    if (agent.sessionId) {
      if (!sessions.some((s) => s.id === agent.sessionId)) {
        await refreshAll();
      }
      navigate(`/c/${agent.sessionId}`);
      return;
    }
    const dabaiSession = sessions.find((s) => !s.agentId || s.agentId === 'dabai') ?? sessions[0];
    navigate(dabaiSession ? `/c/${dabaiSession.id}` : '/');
  };

  const handleSaveAgent = async (data: UpsertAgentRequest, editingId?: string) => {
    const saved = editingId ? await updateAgent(editingId, data) : await createAgent(data);
    await refreshAll();
    if (!editingId && saved.sessionId) {
      navigate(`/c/${saved.sessionId}`);
    }
  };

  const handleDeleteAgent = async (id: string) => {
    const target = agents.find((a) => a.id === id);
    await deleteAgent(id);
    const { sessions: nextSessions } = await refreshAll();
    if (target?.sessionId && target.sessionId === activeId) {
      navigate(nextSessions[0] ? `/c/${nextSessions[0].id}` : '/', { replace: true });
    }
  };

  const handleTriggerAgent = async (agent: AgentProfile) => {
    try {
      setError(null);
      await triggerAgent(agent.id);
      setNotice(`已触发「${agent.name}」在后台执行，点击「进入对话」即可查看实时回复。`);
      setTimeout(() => setNotice(null), 3500);
    } catch (e) {
      setError(e instanceof Error ? e.message : '触发失败');
    }
  };

  const handleNew = async () => {
    const created = await createSession();
    setSessions((prev) => [created, ...prev]);
    setSidebarOpen(false);
    navigate(`/c/${created.id}`);
  };

  const handleDelete = async (id: string) => {
    await deleteSession(id);
    const rest = sessions.filter((s) => s.id !== id);
    if (!rest.length) {
      const fresh = await createSession();
      setSessions([fresh]);
      navigate(`/c/${fresh.id}`, { replace: true });
      return;
    }
    setSessions(rest);
    if (id === activeId) navigate(`/c/${rest[0].id}`, { replace: true });
  };

  const handleSend = async (text: string, mode?: PromptMode, attachments?: PromptAttachmentInput[]) => {
    if (!activeId || (!text.trim() && (!attachments || attachments.length === 0))) return;
    try {
      setError(null);
      await sendPrompt(activeId, { content: text, mode, attachments });
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    }
  };

  const handlePreemptScreen = async () => {
    try {
      setError(null);
      const lease = await preemptScreenLease();
      setScreenLease(lease);
    } catch (e) {
      setError(e instanceof Error ? e.message : '接管屏幕失败');
    }
  };

  const handleResumeScreen = async () => {
    try {
      setError(null);
      const res = await resumeScreenLease(activeId);
      setScreenLease(res.lease);
    } catch (e) {
      setError(e instanceof Error ? e.message : '归还屏幕续跑失败');
    }
  };

  const handleResolveApproval = async (approvalId: string, decision: 'approve' | 'reject') => {
    try {
      setError(null);
      await resolveApproval(approvalId, { decision });
    } catch (e) {
      setError(e instanceof Error ? e.message : '审批处理失败');
    }
  };

  const exists = Boolean(activeId && sessions.some((s) => s.id === activeId));
  const activeAgent = active ? (agents.find((a) => a.id === active.agentId) ?? null) : null;
  const activeWorkerTask = active?.id
    ? (tasks.find((t) => t.workerSessionId === active.id) ?? null)
    : null;
  const defaultLandingSession =
    sessions.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker) ??
    sessions.find((s) => !s.isWorker) ??
    sessions[0];

  const handleToggleTask = async (task: TaskItem) => {
    const nextStatus = task.status === 'done' ? 'todo' : 'done';
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: nextStatus } : t)));
    try {
      await updateTask(task.id, { status: nextStatus });
      setTasks(await listTasks());
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新任务状态失败');
      void refreshAll().catch(() => {});
    }
  };

  const handleCreateTask = async (req: CreateTaskRequest): Promise<TaskItem> => {
    const created = await createTask(req);
    const [nextTasks, nextSessions] = await Promise.all([listTasks(), listSessions()]);
    setTasks(nextTasks);
    setSessions(nextSessions);
    return created;
  };

  const handleUpdateTask = async (id: string, req: UpdateTaskRequest) => {
    await updateTask(id, req);
    setTasks(await listTasks());
  };

  const handleDispatchTask = async (id: string) => {
    await dispatchTask(id);
    const [nextTasks, nextSessions] = await Promise.all([listTasks(), listSessions()]);
    setTasks(nextTasks);
    setSessions(nextSessions);
  };

  const handleStopTask = async (id: string) => {
    await stopTask(id);
    setTasks(await listTasks());
  };

  const handleDeleteTask = async (id: string) => {
    await deleteTask(id);
    const [nextTasks, nextSessions] = await Promise.all([listTasks(), listSessions()]);
    setTasks(nextTasks);
    setSessions(nextSessions);
  };

  const handleClearCompletedTasks = async () => {
    await clearCompletedTasks();
    const [nextTasks, nextSessions] = await Promise.all([listTasks(), listSessions()]);
    setTasks(nextTasks);
    setSessions(nextSessions);
  };

  if (authRequired) {
    return (
      <div className="app app--auth">
        <form
          className="app__auth-card"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmitToken();
          }}
        >
          <img src="/avatar.jpg" alt="Dabai" className="app__auth-logo" />
          <h1>输入访问令牌</h1>
          <p>当前 Brain 已开启 OWNER_TOKEN 鉴权，请输入令牌后继续使用。</p>
          {error && <div className="app__auth-err">{error}</div>}
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="请输入 brain/.env 中配置的 OWNER_TOKEN"
            autoFocus
          />
          <button type="submit" disabled={loading || !tokenInput.trim()}>
            {loading ? '验证中...' : '解锁进入 Dabai'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app">
      <Sidebar
        agents={agents}
        sessions={sessions}
        tasks={tasks}
        theme={theme}
        activeId={activeId}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onCreate={() => void handleNew()}
        onDelete={(id) => void handleDelete(id)}
        onToggleTask={(task) => void handleToggleTask(task)}
        onQuickAddTask={async (title, dispatchNow) => {
          await handleCreateTask({
            title,
            kind: dispatchNow ? 'agent' : 'manual',
            dispatchNow: Boolean(dispatchNow),
          });
        }}
        onOpenNewAgent={() => {
          setEditingAgent(null);
          setAgentModalOpen(true);
          setSidebarOpen(false);
        }}
        onEditAgent={(agent) => {
          setEditingAgent(agent);
          setAgentModalOpen(true);
          setSidebarOpen(false);
        }}
        onOpenSettings={() => {
          setSettingsModalOpen(true);
          setSidebarOpen(false);
        }}
        onToggleTheme={handleToggleTheme}
      />

      <div className="app__main">
        <TopNav
          tabs={navTabs}
          activeKey={activeTab}
          onSelect={handleSelectTab}
          onOpenMenu={() => setSidebarOpen(true)}
          onNewChat={() => void handleNew()}
        />

        {toast && (
          <div
            className="app__toast"
            onClick={() => {
              navigate(`/c/${toast.sessionId}`);
              setToast(null);
            }}
          >
            <AgentAvatar avatar={toast.avatar} name={toast.agentName} size="sm" />
            <div className="app__toast-body">
              <div className="app__toast-title">{toast.agentName}</div>
              <div className="app__toast-preview">{toast.preview}</div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setToast(null);
              }}
              className="app__toast-close"
              aria-label="关闭提醒"
            >
              <X size={14} />
            </button>
          </div>
        )}

        <Routes>
          <Route
            path="/"
            element={
              defaultLandingSession ? (
                <Navigate to={`/c/${defaultLandingSession.id}`} replace />
              ) : (
                <main className="app__loading">{loading ? '正在连接 Dabai Brain...' : error || '暂无会话'}</main>
              )
            }
          />
          <Route
            path="/c/:sessionId"
            element={
              loading ? (
                <main className="app__loading">正在加载会话...</main>
              ) : exists && active && active.id === activeId ? (
                <ChatView
                  key={active.id}
                  session={active}
                  agent={activeAgent}
                  workerTask={activeWorkerTask}
                  screenLease={screenLease ?? active.screenLease ?? null}
                  errorBanner={error}
                  onSend={(t, m, atts) => void handleSend(t, m, atts)}
                  onAbort={() => activeId && void abortSession(activeId)}
                  onPreemptScreen={handlePreemptScreen}
                  onResumeScreen={handleResumeScreen}
                  onOpenTasks={(taskId) =>
                    navigate(taskId ? `/tasks?task=${encodeURIComponent(taskId)}` : '/tasks')
                  }
                  onEditAgent={
                    activeAgent && !activeAgent.isDefault
                      ? () => {
                          setEditingAgent(activeAgent);
                          setAgentModalOpen(true);
                        }
                      : undefined
                  }
                  onTriggerAgent={
                    activeAgent && !activeAgent.isDefault
                      ? () => void handleTriggerAgent(activeAgent)
                      : undefined
                  }
                  onResolveApproval={handleResolveApproval}
                />
              ) : exists ? (
                <main className="app__loading">正在同步...</main>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />
          <Route
            path="/tasks"
            element={
              <TasksPage
                tasks={tasks}
                onCreate={handleCreateTask}
                onUpdate={handleUpdateTask}
                onDispatch={handleDispatchTask}
                onStop={handleStopTask}
                onDelete={handleDeleteTask}
                onClearCompleted={handleClearCompletedTasks}
                onOpenSession={(sid) => navigate(`/c/${sid}`)}
              />
            }
          />
          <Route
            path="/agents"
            element={
              <AgentsPage
                agents={agents}
                notice={notice}
                error={error}
                onOpenNew={() => {
                  setEditingAgent(null);
                  setAgentModalOpen(true);
                }}
                onEdit={(agent) => {
                  setEditingAgent(agent);
                  setAgentModalOpen(true);
                }}
                onTrigger={(agent) => void handleTriggerAgent(agent)}
                onOpenChat={(agent) => void handleOpenAgentChat(agent)}
              />
            }
          />
          <Route path="/memory" element={<MemoryPage agents={agents} />} />
          <Route
            path="/tools"
            element={
              <ToolsPage
                key={toolsRefreshKey}
                onGoChat={() => handleSelectTab('chat')}
                onOpenSession={(sid) => navigate(`/c/${sid}`)}
              />
            }
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </div>

      <AgentModal
        open={agentModalOpen}
        editing={editingAgent}
        onClose={() => setAgentModalOpen(false)}
        onSave={handleSaveAgent}
        onDelete={handleDeleteAgent}
        onTrigger={async (id) => {
          const target = agents.find((a) => a.id === id);
          if (target) await handleTriggerAgent(target);
        }}
      />

      <ModelSettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onSaved={() => setToolsRefreshKey((k) => k + 1)}
      />
    </div>
  );
}

export default App;
