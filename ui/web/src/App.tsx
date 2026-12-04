import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Brain, MessageSquare, Wrench, X } from 'lucide-react';
import type {
  AgentProfile,
  PromptMode,
  SessionDetail,
  SessionSummary,
  UpsertAgentRequest,
} from '@dabai/shared';
import {
  abortSession,
  createAgent,
  createSession,
  deleteAgent,
  deleteSession,
  listAgents,
  listSessions,
  markAgentRead,
  sendPrompt,
  subscribeGlobalEvents,
  subscribeSession,
  triggerAgent,
  updateAgent,
} from './api/chat';
import { AgentModal } from './components/AgentModal';
import { Sidebar } from './components/Sidebar';
import { TopNav, type TopNavTab } from './components/TopNav';
import { ChatView } from './pages/ChatView';
import { NotFound } from './pages/NotFound';
import { PlaceholderPage } from './pages/PlaceholderPage';
import './App.scss';

const NAV_TABS: TopNavTab[] = [
  { key: 'chat', label: '对话', icon: <MessageSquare size={14} /> },
  { key: 'memory', label: '记忆', icon: <Brain size={14} /> },
  { key: 'tools', label: '工具', icon: <Wrench size={14} /> },
];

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
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentProfile | null>(null);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const lastSessionIdRef = useRef<string | undefined>(undefined);
  const navigate = useNavigate();
  const location = useLocation();

  const activeId = useMatch('/c/:sessionId')?.params.sessionId;
  if (activeId) lastSessionIdRef.current = activeId;

  const activeTab =
    location.pathname === '/memory'
      ? 'memory'
      : location.pathname === '/tools'
        ? 'tools'
        : 'chat';

  const refreshAll = useCallback(async () => {
    const [agentList, sessionList] = await Promise.all([listAgents(), listSessions()]);
    const ensuredSessions = sessionList.length ? sessionList : [await createSession()];
    setAgents(agentList);
    setSessions(ensuredSessions);
    return ensuredSessions;
  }, []);

  useEffect(() => {
    refreshAll()
      .catch((e) => setError(e instanceof Error ? e.message : '无法连接 brain 服务'))
      .finally(() => setLoading(false));
  }, [refreshAll]);

  // 订阅全局事件流：定时角色主动发消息时更新红点、弹应用内提示 + 系统桌面通知
  useEffect(() => {
    return subscribeGlobalEvents((ev) => {
      if (ev.type === 'agents_changed') {
        void refreshAll();
      } else if (ev.type === 'agent_notification') {
        void refreshAll();
        setToast({
          id: `${ev.agentId}-${ev.createdAt}`,
          avatar: ev.avatar,
          agentName: ev.agentName,
          preview: ev.preview,
          sessionId: ev.sessionId,
        });
        window.setTimeout(() => {
          setToast((cur) => (cur?.id === `${ev.agentId}-${ev.createdAt}` ? null : cur));
        }, 7000);

        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification(`${ev.avatar} ${ev.agentName}`, {
            body: ev.preview,
            icon: '/avatar.jpg',
          });
          n.onclick = () => {
            window.focus();
            navigate(`/c/${ev.sessionId}`);
          };
        }
      }
    });
  }, [refreshAll, navigate]);

  // 进入某个专项角色会话时自动清除未读红点
  useEffect(() => {
    if (!activeId) return;
    const matchedAgent = agents.find((a) => !a.isDefault && a.sessionId === activeId);
    if (matchedAgent && matchedAgent.unreadCount > 0) {
      void markAgentRead(matchedAgent.id);
    }
  }, [activeId, agents]);

  useEffect(() => {
    if (!activeId) {
      setActive(null);
      return;
    }
    return subscribeSession(activeId, (ev) => {
      if (ev.type === 'session') {
        setActive(ev.session);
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
  }, [activeId]);

  const activeAgent = active ? agents.find((a) => a.id === active.agentId) ?? null : null;

  useEffect(() => {
    if (activeTab === 'memory') {
      document.title = '记忆 · Dabai';
    } else if (activeTab === 'tools') {
      document.title = '工具 · Dabai';
    } else {
      document.title = active ? `${active.title} · Dabai` : 'Dabai · Personal Agent';
    }
  }, [active, activeTab]);

  const handleSelectTab = (key: string) => {
    if (key === 'chat') {
      const targetId = lastSessionIdRef.current ?? sessions[0]?.id;
      navigate(targetId ? `/c/${targetId}` : '/');
    } else {
      navigate(`/${key}`);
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
    const dabaiRest = rest.filter((s) => !s.agentId || s.agentId === 'dabai');
    if (!dabaiRest.length) {
      const fresh = await createSession();
      setSessions([fresh, ...rest]);
      navigate(`/c/${fresh.id}`, { replace: true });
      return;
    }
    setSessions(rest);
    if (id === activeId) navigate(`/c/${dabaiRest[0].id}`, { replace: true });
  };

  const handleSend = async (text: string, mode?: PromptMode) => {
    if (!activeId || !text.trim()) return;
    try {
      setError(null);
      await sendPrompt(activeId, { content: text, mode });
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    }
  };

  const handleSaveAgent = async (data: UpsertAgentRequest, editingId?: string) => {
    if (editingId) {
      await updateAgent(editingId, data);
      await refreshAll();
    } else {
      const created = await createAgent(data);
      await refreshAll();
      if (created.sessionId) {
        setSidebarOpen(false);
        navigate(`/c/${created.sessionId}`);
      }
    }
  };

  const handleDeleteAgent = async (id: string) => {
    const target = agents.find((a) => a.id === id);
    await deleteAgent(id);
    const nextSessions = await refreshAll();
    if (target?.sessionId && target.sessionId === activeId) {
      const fallback = nextSessions.find((s) => !s.agentId || s.agentId === 'dabai') ?? nextSessions[0];
      navigate(fallback ? `/c/${fallback.id}` : '/', { replace: true });
    }
  };

  const handleTriggerAgent = async (id: string) => {
    try {
      setError(null);
      await triggerAgent(id);
      const target = agents.find((a) => a.id === id);
      if (target?.sessionId && target.sessionId !== activeId) {
        navigate(`/c/${target.sessionId}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '触发角色失败');
    }
  };

  const exists = Boolean(activeId && sessions.some((s) => s.id === activeId));
  const defaultLandingSession = sessions.find((s) => !s.agentId || s.agentId === 'dabai') ?? sessions[0];

  return (
    <div className="app">
      <Sidebar
        agents={agents}
        sessions={sessions}
        activeId={activeId}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onCreate={() => void handleNew()}
        onDelete={(id) => void handleDelete(id)}
        onOpenNewAgent={() => {
          setEditingAgent(null);
          setModalOpen(true);
        }}
        onEditAgent={(agent) => {
          setEditingAgent(agent);
          setModalOpen(true);
        }}
      />

      <div className="app__main">
        <TopNav
          tabs={NAV_TABS}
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
            <div className="app__toast-icon">{toast.avatar}</div>
            <div className="app__toast-body">
              <div className="app__toast-title">{toast.agentName} 发来新提醒</div>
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
                  errorBanner={error}
                  onSend={(t, m) => void handleSend(t, m)}
                  onAbort={() => activeId && void abortSession(activeId)}
                  onEditAgent={
                    activeAgent && !activeAgent.isDefault
                      ? () => {
                          setEditingAgent(activeAgent);
                          setModalOpen(true);
                        }
                      : undefined
                  }
                  onTriggerAgent={
                    activeAgent && !activeAgent.isDefault
                      ? () => void handleTriggerAgent(activeAgent.id)
                      : undefined
                  }
                />
              ) : exists ? (
                <main className="app__loading">正在同步...</main>
              ) : (
                <Navigate to="/" replace />
              )
            }
          />
          <Route
            path="/memory"
            element={
              <PlaceholderPage
                icon={<Brain size={22} />}
                title="记忆空间"
                description="这里将用于浏览和管理 Dabai 的长期记忆与工作区上下文，你可以直接在这个路由下扩展页面。"
              />
            }
          />
          <Route
            path="/tools"
            element={
              <PlaceholderPage
                icon={<Wrench size={22} />}
                title="工具与沙箱"
                description="这里将用于管理内置工具、Skill 与执行沙箱能力，你可以直接在这个路由下扩展页面。"
              />
            }
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </div>

      <AgentModal
        open={modalOpen}
        editing={editingAgent}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveAgent}
        onDelete={handleDeleteAgent}
        onTrigger={handleTriggerAgent}
      />
    </div>
  );
}

export default App;
