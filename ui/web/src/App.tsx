import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Bot, Brain, CheckSquare, MessageSquare, Wrench } from 'lucide-react';
import type {
  AgentProfile,
  PromptAttachmentInput,
  PromptMode,
  UpsertAgentRequest,
} from '@dabai/shared';
import {
  abortSession,
  createAgent,
  createSession,
  deleteAgent,
  deleteSession,
  markAgentRead,
  preemptScreenLease,
  resolveApproval,
  resumeScreenLease,
  sendPrompt,
  triggerAgent,
  updateAgent,
} from './api/chat';
import { AgentModal } from './components/AgentModal';
import { AuthGate } from './components/AuthGate';
import { ModelSettingsModal, type SettingsTabKey } from './components/ModelSettingsModal';
import { Sidebar } from './components/Sidebar';
import { ToastBanner } from './components/ToastBanner';
import { TopNav, type TopNavTab } from './components/TopNav';
import { useTaskActions } from './hooks/useTaskActions';
import { useWorkspaceStreams } from './hooks/useWorkspaceStreams';
import { ChatView } from './pages/ChatView';
import { NotFound } from './pages/NotFound';
import { resolveDabaiAvatarSrc } from './utils/avatar';
import { applyThemeMode, getInitialTheme, type ThemeMode } from './utils/theme';
import './App.scss';

const AgentsPage = lazy(() => import('./pages/AgentsPage').then((m) => ({ default: m.AgentsPage })));
const MemoryPage = lazy(() => import('./pages/MemoryPage').then((m) => ({ default: m.MemoryPage })));
const TasksPage = lazy(() => import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })));
const ToolsPage = lazy(() => import('./pages/ToolsPage').then((m) => ({ default: m.ToolsPage })));

export function App() {
  const [notice, setNotice] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentProfile | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>('profile');
  const [toolsRefreshKey, setToolsRefreshKey] = useState(0);
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const lastSessionIdRef = useRef<string | undefined>(undefined);

  const navigate = useNavigate();
  const location = useLocation();
  const activeId = useMatch('/c/:sessionId')?.params.sessionId;
  if (activeId && !activeId.startsWith('worker-')) lastSessionIdRef.current = activeId;

  const navigateToSession = useCallback(
    (sessionId: string) => navigate(`/c/${sessionId}`),
    [navigate],
  );

  const {
    agents,
    sessions,
    setSessions,
    tasks,
    setTasks,
    loading,
    active,
    sessionMissing,
    error,
    setError,
    authRequired,
    tokenInput,
    setTokenInput,
    toast,
    setToast,
    screenLease,
    setScreenLease,
    wechatStatus,
    refreshAll,
    refreshActiveSession,
    handleSubmitToken,
  } = useWorkspaceStreams({
    activeId,
    onNavigateSession: navigateToSession,
  });

  const taskActions = useTaskActions({ setTasks, setSessions, setError, refreshAll });

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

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

  useEffect(() => {
    if (activeTab === 'tasks') document.title = '任务 · Dabai';
    else if (activeTab === 'agents') document.title = '助手 · Dabai';
    else if (activeTab === 'memory') document.title = '记忆 · Dabai';
    else if (activeTab === 'tools') document.title = '工具 · Dabai';
    else document.title = active && active.id === activeId ? `${active.title} · Dabai` : 'Dabai · Personal Agent';
  }, [active, activeId, activeTab]);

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
      await markAgentRead(agent.id).catch(() => {});
    }
    if (agent.sessionId) {
      if (!sessions.some((s) => s.id === agent.sessionId)) {
        await refreshAll().catch(() => {});
      }
      navigate(`/c/${agent.sessionId}`);
      return;
    }
    const dabaiSession =
      sessions.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker) ??
      sessions.find((s) => !s.isWorker) ??
      sessions[0];
    navigate(dabaiSession ? `/c/${dabaiSession.id}` : '/');
  };

  const handleSaveAgent = async (data: UpsertAgentRequest, editingId?: string) => {
    const saved = editingId ? await updateAgent(editingId, data) : await createAgent(data);
    await refreshAll();
    if (!editingId && saved.sessionId) navigate(`/c/${saved.sessionId}`);
  };

  const openSettings = useCallback((tab: SettingsTabKey = 'profile') => {
    setSettingsTab(tab);
    setSettingsModalOpen(true);
    setSidebarOpen(false);
  }, []);

  const handleUpdateDabaiProfile = useCallback(
    async (payload: Partial<UpsertAgentRequest>) => {
      try {
        setError(null);
        await updateAgent('dabai', payload);
        await refreshAll();
      } catch (e) {
        const msg = e instanceof Error ? e.message : '更新个人助手资料失败';
        setError(msg);
        throw e;
      }
    },
    [refreshAll, setError],
  );

  const handleDeleteAgent = async (id: string) => {
    const target = agents.find((a) => a.id === id);
    await deleteAgent(id);
    const { sessions: nextSessions } = await refreshAll();
    if (target?.sessionId && target.sessionId === activeId) {
      const nextMain =
        nextSessions.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker) ??
        nextSessions.find((s) => !s.isWorker) ??
        nextSessions[0];
      navigate(nextMain ? `/c/${nextMain.id}` : '/', { replace: true });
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
    try {
      setError(null);
      const created = await createSession();
      setSessions((prev) => [created, ...prev]);
      setSidebarOpen(false);
      navigate(`/c/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建新对话失败');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      setError(null);
      await deleteSession(id);
      const rest = sessions.filter((s) => s.id !== id);
      const mainRest = rest.filter((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker);
      if (mainRest.length === 0) {
        const fresh = await createSession();
        setSessions([fresh, ...rest]);
        if (id === activeId) navigate(`/c/${fresh.id}`, { replace: true });
        return;
      }
      setSessions(rest);
      if (id === activeId) {
        if (lastSessionIdRef.current === id) lastSessionIdRef.current = mainRest[0].id;
        navigate(`/c/${mainRest[0].id}`, { replace: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除对话失败');
    }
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

  const handleAbort = async () => {
    if (!activeId) return;
    try {
      await abortSession(activeId);
    } catch (e) {
      setError(e instanceof Error ? e.message : '停止任务失败');
    }
  };

  const handlePreemptScreen = async () => {
    try {
      setError(null);
      setScreenLease(await preemptScreenLease());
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
      // 审批单若已在微信端处理或已超时过期，主动重拉会话快照解除前端输入锁定
      await refreshActiveSession(activeId);
    }
  };

  const dabaiAgent = agents.find((a) => a.isDefault || a.id === 'dabai') ?? null;
  const dabaiAvatar = dabaiAgent?.avatar ?? 'dabai';
  const activeAgent = active
    ? active.agentId && active.agentId !== 'dabai'
      ? (agents.find((a) => a.id === active.agentId) ?? null)
      : dabaiAgent
    : null;
  const activeWorkerTask = active?.id
    ? (tasks.find((t) => t.workerSessionId === active.id) ?? null)
    : null;

  useEffect(() => {
    const iconEl = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!iconEl) return;
    const src = resolveDabaiAvatarSrc(dabaiAvatar);
    iconEl.href = src;
    iconEl.type = src.startsWith('data:image/png') || src.endsWith('.png') ? 'image/png' : 'image/jpeg';
  }, [dabaiAvatar]);

  const defaultLandingSession =
    sessions.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker) ??
    sessions.find((s) => !s.isWorker) ??
    sessions[0];

  if (authRequired) {
    return (
      <AuthGate
        tokenInput={tokenInput}
        loading={loading}
        error={error}
        onTokenChange={setTokenInput}
        onSubmit={handleSubmitToken}
      />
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
        onToggleTask={(task) => void taskActions.handleToggleTask(task)}
        onQuickAddTask={async (title, dispatchNow) => {
          await taskActions.handleCreateTask({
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
        onOpenSettings={openSettings}
        dabaiAvatar={dabaiAvatar}
        onChangeTheme={setTheme}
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
          <ToastBanner
            toast={toast}
            onOpen={(sid) => {
              navigate(`/c/${sid}`);
              setToast(null);
            }}
            onDismiss={() => setToast(null)}
          />
        )}

        <Suspense fallback={<main className="app__loading">正在加载页面...</main>}>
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
                ) : sessionMissing ? (
                  <Navigate to="/" replace />
                ) : active && active.id === activeId ? (
                  <ChatView
                    key={active.id}
                    session={active}
                    agent={activeAgent}
                    dabaiAvatar={dabaiAvatar}
                    workerTask={activeWorkerTask}
                    screenLease={screenLease ?? active.screenLease ?? null}
                    errorBanner={error}
                    onSend={(t, m, atts) => void handleSend(t, m, atts)}
                    onAbort={() => void handleAbort()}
                    onPreemptScreen={handlePreemptScreen}
                    onResumeScreen={handleResumeScreen}
                    onOpenDabaiSettings={() => openSettings('profile')}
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
                ) : (
                  <main className="app__loading">{error || '正在同步会话...'}</main>
                )
              }
            />
            <Route
              path="/tasks"
              element={
                <TasksPage
                  tasks={tasks}
                  onCreate={taskActions.handleCreateTask}
                  onUpdate={taskActions.handleUpdateTask}
                  onDispatch={taskActions.handleDispatchTask}
                  onStop={taskActions.handleStopTask}
                  onDelete={taskActions.handleDeleteTask}
                  onClearCompleted={taskActions.handleClearCompletedTasks}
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
                  onOpenDabaiSettings={() => openSettings('profile')}
                />
              }
            />
            <Route path="/memory" element={<MemoryPage agents={agents} />} />
            <Route
              path="/tools"
              element={
                <ToolsPage
                  key={toolsRefreshKey}
                  liveWechatStatus={wechatStatus}
                  onGoChat={() => handleSelectTab('chat')}
                  onOpenSession={(sid) => navigate(`/c/${sid}`)}
                />
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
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
        initialTab={settingsTab}
        dabaiAgent={dabaiAgent}
        onClose={() => setSettingsModalOpen(false)}
        onSaveProfile={handleUpdateDabaiProfile}
        onSaved={() => setToolsRefreshKey((k) => k + 1)}
      />
    </div>
  );
}

export default App;
