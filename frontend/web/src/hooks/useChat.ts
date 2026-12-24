import { useCallback, useEffect, useState } from 'react';
import {
  apiClient,
  type ChatMessage,
  type ConfirmRequestEvent,
  type SessionSummary,
  type SkillSummary,
  type ToolTraceItem,
} from '../api/client';

export function useChat() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [toolTraces, setToolTraces] = useState<ToolTraceItem[]>([]);
  const [pendingConfirm, setPendingConfirm] =
    useState<ConfirmRequestEvent | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [memoryContent, setMemoryContent] = useState('');
  const [skills, setSkills] = useState<SkillSummary[]>([]);

  const refreshSessions = useCallback(async () => {
    const { sessions: list } = await apiClient.listSessions();
    setSessions(list);
    return list;
  }, []);

  const refreshMemory = useCallback(async () => {
    const res = await apiClient.getMemory();
    setMemoryContent(res.content);
    setSkills(res.skills);
  }, []);

  const selectSession = useCallback(async (sessionId: string) => {
    setActiveSessionId(sessionId);
    setError(null);
    setStreamingText('');
    setToolTraces([]);
    setPendingConfirm(null);
    const { messages: loaded } = await apiClient.loadSession(sessionId);
    setMessages(loaded);
  }, []);

  const createSession = useCallback(async () => {
    const { session } = await apiClient.createSession();
    await refreshSessions();
    setActiveSessionId(session.id);
    setMessages([]);
    setStreamingText('');
    setToolTraces([]);
    setPendingConfirm(null);
    setError(null);
    return session;
  }, [refreshSessions]);

  const deleteSession = useCallback(
    async (sessionId: string) => {
      await apiClient.deleteSession(sessionId);
      const list = await refreshSessions();
      if (activeSessionId === sessionId) {
        if (list[0]) {
          await selectSession(list[0].id);
        } else {
          setActiveSessionId(null);
          setMessages([]);
        }
      }
    },
    [activeSessionId, refreshSessions, selectSession],
  );

  useEffect(() => {
    void (async () => {
      try {
        const list = await refreshSessions();
        if (list[0]) {
          await selectSession(list[0].id);
        } else {
          await createSession();
        }
        await refreshMemory();
      } catch (err) {
        setError(err instanceof Error ? err.message : '无法连接后端服务');
      }
    })();
  }, [createSession, refreshMemory, refreshSessions, selectSession]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isStreaming) return;

      let targetId = activeSessionId;
      if (!targetId) {
        const created = await createSession();
        targetId = created.id;
      }

      const optimisticUser: ChatMessage = {
        id: `local_${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);
      setIsStreaming(true);
      setStreamingText('');
      setToolTraces([]);
      setPendingConfirm(null);
      setError(null);

      try {
        await apiClient.streamChat(targetId, text, {
          onDelta: (chunk) => {
            setStreamingText((prev) => prev + chunk);
          },
          onToolStart: (payload) => {
            setToolTraces((prev) => [
              ...prev,
              {
                callId: payload.callId,
                tool: payload.tool,
                args: payload.args,
                status: 'running',
              },
            ]);
          },
          onConfirmRequest: (payload) => {
            setPendingConfirm(payload);
          },
          onToolResult: (payload) => {
            setPendingConfirm((cur) =>
              cur?.callId === payload.callId ? null : cur,
            );
            setToolTraces((prev) =>
              prev.map((item) =>
                item.callId === payload.callId
                  ? {
                      ...item,
                      status: payload.ok ? 'done' : 'error',
                      output: payload.output,
                    }
                  : item,
              ),
            );
          },
          onDone: () => {
            setPendingConfirm(null);
          },
          onError: (payload) => {
            setError(payload.message);
          },
        });

        await Promise.all([selectSession(targetId), refreshSessions()]);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsStreaming(false);
        setStreamingText('');
        setPendingConfirm(null);
      }
    },
    [
      activeSessionId,
      createSession,
      isStreaming,
      refreshSessions,
      selectSession,
    ],
  );

  const respondConfirm = useCallback(
    async (approved: boolean) => {
      if (!pendingConfirm) return;
      const targetId = pendingConfirm.id;
      setPendingConfirm(null);
      try {
        await apiClient.submitConfirm(targetId, approved);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [pendingConfirm],
  );

  const saveMemory = useCallback(
    async (content: string) => {
      await apiClient.saveMemory(content);
      setMemoryContent(content);
      await refreshMemory();
    },
    [refreshMemory],
  );

  return {
    sessions,
    activeSessionId,
    messages,
    streamingText,
    toolTraces,
    pendingConfirm,
    isStreaming,
    error,
    memoryContent,
    skills,
    selectSession,
    createSession,
    deleteSession,
    sendMessage,
    respondConfirm,
    saveMemory,
  };
}
