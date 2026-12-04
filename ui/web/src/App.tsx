import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Brain, MessageSquare, Wrench } from 'lucide-react';
import type { PromptMode, SessionDetail, SessionSummary } from '@dabai/shared';
import {
  abortSession,
  createSession,
  deleteSession,
  listSessions,
  sendPrompt,
  subscribeSession,
} from './api/chat';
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

export function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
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

  useEffect(() => {
    listSessions()
      .then(async (list) => setSessions(list.length ? list : [await createSession()]))
      .catch((e) => setError(e instanceof Error ? e.message : '无法连接 brain 服务'))
      .finally(() => setLoading(false));
  }, []);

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
    if (!rest.length) {
      const fresh = await createSession();
      setSessions([fresh]);
      navigate(`/c/${fresh.id}`, { replace: true });
      return;
    }
    setSessions(rest);
    if (id === activeId) navigate(`/c/${rest[0].id}`, { replace: true });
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

  const exists = Boolean(activeId && sessions.some((s) => s.id === activeId));

  return (
    <div className="app">
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onCreate={() => void handleNew()}
        onDelete={(id) => void handleDelete(id)}
      />

      <div className="app__main">
        <TopNav
          tabs={NAV_TABS}
          activeKey={activeTab}
          onSelect={handleSelectTab}
          onOpenMenu={() => setSidebarOpen(true)}
          onNewChat={() => void handleNew()}
        />

        <Routes>
          <Route
            path="/"
            element={
              sessions.length ? (
                <Navigate to={`/c/${sessions[0].id}`} replace />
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
                  errorBanner={error}
                  onSend={(t, m) => void handleSend(t, m)}
                  onAbort={() => activeId && void abortSession(activeId)}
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
    </div>
  );
}

export default App;
