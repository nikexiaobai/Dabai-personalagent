import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useMatch, useNavigate } from 'react-router-dom';
import { streamChat } from './api/chat';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './pages/ChatView';
import { NotFound } from './pages/NotFound';
import type { Message, Session } from '@dabai/shared';
import './App.scss';

const INITIAL_SESSIONS: Session[] = [
  {
    id: 's-1',
    title: '新对话',
    messages: [],
  },
];

export function App() {
  const [sessions, setSessions] = useState<Session[]>(INITIAL_SESSIONS);
  const [thinkingSessionId, setThinkingSessionId] = useState<string | null>(null);
  const navigate = useNavigate();

  // 会话由 URL 决定：/c/:sessionId
  const match = useMatch('/c/:sessionId');
  const activeId = match?.params.sessionId;
  const activeSession = sessions.find((s) => s.id === activeId);

  useEffect(() => {
    document.title = activeSession
      ? `${activeSession.title} · Dabai`
      : 'Dabai · Personal Agent';
  }, [activeSession]);

  const handleNewChat = () => {
    const id = `s-${Date.now()}`;
    setSessions((prev) => [{ id, title: '新对话', messages: [] }, ...prev]);
    navigate(`/c/${id}`);
  };

  const handleDeleteChat = (id: string) => {
    const rest = sessions.filter((s) => s.id !== id);

    if (rest.length === 0) {
      const fresh: Session = { id: `s-${Date.now()}`, title: '新对话', messages: [] };
      setSessions([fresh]);
      navigate(`/c/${fresh.id}`, { replace: true });
      return;
    }

    setSessions(rest);
    if (id === activeId) {
      navigate(`/c/${rest[0].id}`, { replace: true });
    }
  };

  const sendMessage = async (rawText: string) => {
    const content = rawText.trim();
    if (!content || !activeSession || thinkingSessionId === activeSession.id) return;

    const sessionId = activeSession.id;
    const isFirst = activeSession.messages.length === 0;

    const userMsg: Message = {
      id: `m-${Date.now()}`,
      role: 'user',
      content,
    };

    const assistantMsgId = `m-a-${Date.now() + 1}`;
    const historyForApi = [...activeSession.messages, userMsg].map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              title: isFirst ? content.slice(0, 16) : s.title,
              messages: [...s.messages, userMsg],
            }
          : s,
      ),
    );
    setThinkingSessionId(sessionId);

    const appendText = (chunk: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const exists = s.messages.some((m) => m.id === assistantMsgId);
          if (!exists) {
            return {
              ...s,
              messages: [
                ...s.messages,
                { id: assistantMsgId, role: 'assistant', content: chunk },
              ],
            };
          }
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + chunk } : m,
            ),
          };
        }),
      );
    };

    try {
      await streamChat({
        sessionId,
        messages: historyForApi,
        onDelta: (text) => {
          appendText(text);
        },
        onError: (errMsg) => {
          appendText(`\n\n[流式响应异常] ${errMsg}`);
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法连接到 brain 后端';
      appendText(`暂时连不上 brain 服务（${msg}），请确认后端已在 8787 端口启动。`);
    } finally {
      setThinkingSessionId((prev) => (prev === sessionId ? null : prev));
    }
  };

  const handleActionDecision = (actionId: string, decision: 'approved' | 'rejected') => {
    if (!activeSession) return;

    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? {
              ...s,
              messages: [
                ...s.messages.map((m) =>
                  m.action?.id === actionId
                    ? { ...m, action: { ...m.action, status: decision } }
                    : m,
                ),
                {
                  id: `m-res-${Date.now()}`,
                  role: 'assistant',
                  content:
                    decision === 'approved'
                      ? '好的，已收到你的确认，操作已完成。'
                      : '好的，已取消本次操作，没有做任何改动。',
                },
              ],
            }
          : s,
      ),
    );
  };

  return (
    <div className="app">
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        onCreate={handleNewChat}
        onDelete={handleDeleteChat}
      />

      <Routes>
        <Route
          path="/"
          element={
            sessions.length > 0 ? (
              <Navigate to={`/c/${sessions[0].id}`} replace />
            ) : null
          }
        />
        <Route
          path="/c/:sessionId"
          element={
            activeSession ? (
              <ChatView
                key={activeSession.id}
                session={activeSession}
                isThinking={thinkingSessionId === activeSession.id}
                onSend={sendMessage}
                onDecision={handleActionDecision}
              />
            ) : (
              // 会话不存在（已删除 / 手改链接）→ 回到第一个会话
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
