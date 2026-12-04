import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useMatch, useNavigate } from 'react-router-dom';
import type { AgentEvent, Message, SessionDetail, SessionSummary } from '@dabai/shared';
import {
  abortSession,
  createSession,
  deleteSession,
  listSessions,
  sendPrompt,
  subscribeSessionEvents,
} from './api/chat';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './pages/ChatView';
import { NotFound } from './pages/NotFound';
import './App.scss';

function applyAgentEvent(prev: SessionDetail | null, event: AgentEvent): SessionDetail | null {
  if (event.type === 'snapshot') {
    return event.session;
  }
  if (!prev || prev.id !== event.sessionId) return prev;

  switch (event.type) {
    case 'agent_start':
      return { ...prev, status: 'running', fencingToken: event.fencingToken };

    case 'message_created': {
      const exists = prev.messages.some((m) => m.id === event.message.id);
      const nextMessages = exists
        ? prev.messages.map((m) => (m.id === event.message.id ? event.message : m))
        : [...prev.messages, event.message];
      const nextTitle =
        prev.title === '新对话' && event.message.role === 'user'
          ? event.message.content.slice(0, 18)
          : prev.title;
      return { ...prev, title: nextTitle, messages: nextMessages };
    }

    case 'message_delta':
      return {
        ...prev,
        messages: prev.messages.map((m) =>
          m.id === event.messageId ? { ...m, content: m.content + event.text } : m,
        ),
      };

    case 'message_end':
      return {
        ...prev,
        messages: prev.messages.map((m) => (m.id === event.message.id ? event.message : m)),
      };

    case 'tool_start':
    case 'tool_end':
      return {
        ...prev,
        messages: prev.messages.map((m) => {
          if (m.id !== event.messageId) return m;
          const tools = m.toolCalls ?? [];
          const hasTool = tools.some((t) => t.id === event.tool.id);
          const nextTools = hasTool
            ? tools.map((t) => (t.id === event.tool.id ? event.tool : t))
            : [...tools, event.tool];
          return { ...m, toolCalls: nextTools };
        }),
      };

    case 'queue_updated':
      return { ...prev, queue: event.queue };

    case 'checkpoint':
      return { ...prev, checkpoints: [...prev.checkpoints, event.checkpoint] };

    case 'agent_end':
      return { ...prev, status: event.status };

    case 'error': {
      const errMessage: Message = {
        id: `m-err-${Date.now()}`,
        role: 'assistant',
        content: `[执行异常] ${event.message}`,
        status: 'error',
      };
      return { ...prev, status: 'error', messages: [...prev.messages, errMessage] };
    }

    default:
      return prev;
  }
}

export function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [activeDetail, setActiveDetail] = useState<SessionDetail | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const navigate = useNavigate();

  const match = useMatch('/c/:sessionId');
  const activeId = match?.params.sessionId;

  const refreshSessions = useCallback(async () => {
    try {
      const list = await listSessions();
      setBackendError(null);
      if (list.length === 0) {
        const created = await createSession();
        setSessions([created]);
        return [created];
      }
      setSessions(list);
      return list;
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : '无法连接 brain 服务');
      return [];
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  // 订阅当前会话的 Pi Durable SSE 事件流
  useEffect(() => {
    if (!activeId) {
      setActiveDetail(null);
      return;
    }

    const unsubscribe = subscribeSessionEvents(activeId, (event) => {
      setActiveDetail((prev) => applyAgentEvent(prev, event));

      // 同步侧边栏列表状态与标题
      if (event.type === 'snapshot') {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === event.session.id
              ? {
                  ...s,
                  title: event.session.title,
                  status: event.session.status,
                  updatedAt: event.session.updatedAt,
                }
              : s,
          ),
        );
      } else if (event.type === 'agent_start') {
        setSessions((prev) =>
          prev.map((s) => (s.id === event.sessionId ? { ...s, status: 'running' } : s)),
        );
      } else if (event.type === 'agent_end') {
        setSessions((prev) =>
          prev.map((s) => (s.id === event.sessionId ? { ...s, status: event.status } : s)),
        );
        void refreshSessions();
      } else if (event.type === 'message_created' && event.message.role === 'user') {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === event.sessionId && s.title === '新对话'
              ? { ...s, title: event.message.content.slice(0, 18) }
              : s,
          ),
        );
      }
    });

    return unsubscribe;
  }, [activeId, refreshSessions]);

  useEffect(() => {
    document.title = activeDetail
      ? `${activeDetail.title} · Dabai`
      : 'Dabai · Personal Agent';
  }, [activeDetail]);

  const handleNewChat = async () => {
    try {
      const created = await createSession();
      setSessions((prev) => [created, ...prev]);
      navigate(`/c/${created.id}`);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : '创建会话失败');
    }
  };

  const handleDeleteChat = async (id: string) => {
    await deleteSession(id);
    const rest = sessions.filter((s) => s.id !== id);

    if (rest.length === 0) {
      const fresh = await createSession();
      setSessions([fresh]);
      navigate(`/c/${fresh.id}`, { replace: true });
      return;
    }

    setSessions(rest);
    if (id === activeId) {
      navigate(`/c/${rest[0].id}`, { replace: true });
    }
  };

  const handleSend = async (rawText: string, mode?: 'steer' | 'follow_up') => {
    const content = rawText.trim();
    if (!content || !activeId) return;

    try {
      setBackendError(null);
      await sendPrompt(activeId, { content, mode });
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : '发送失败');
    }
  };

  const handleAbort = async () => {
    if (!activeId) return;
    await abortSession(activeId);
  };

  const sessionExists = Boolean(activeId && sessions.some((s) => s.id === activeId));

  return (
    <div className="app">
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        onCreate={() => void handleNewChat()}
        onDelete={(id) => void handleDeleteChat(id)}
      />

      <Routes>
        <Route
          path="/"
          element={
            sessions.length > 0 ? (
              <Navigate to={`/c/${sessions[0].id}`} replace />
            ) : loadingSessions ? (
              <main className="app__loading">正在连接 Dabai Brain...</main>
            ) : (
              <main className="app__loading">
                {backendError || '未找到会话，请确认 brain 服务已在 8787 端口启动。'}
              </main>
            )
          }
        />
        <Route
          path="/c/:sessionId"
          element={
            loadingSessions ? (
              <main className="app__loading">正在恢复 SQLite 会话...</main>
            ) : sessionExists && activeDetail && activeDetail.id === activeId ? (
              <ChatView
                key={activeDetail.id}
                session={activeDetail}
                errorBanner={backendError}
                onSend={(text, mode) => void handleSend(text, mode)}
                onAbort={() => void handleAbort()}
              />
            ) : sessionExists ? (
              <main className="app__loading">正在同步检查点快照...</main>
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}

export default App;
