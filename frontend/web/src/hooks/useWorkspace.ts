import { useCallback, useEffect, useRef, useState } from 'react';
import { agentService } from '../api/service';
import type {
  ActiveWorkspaceView,
  ApiSettings,
  AttachmentItem,
  HealthResponse,
  SessionSummary,
  SseEvent,
  ToolRunRecord,
  UiMessage,
} from '../types/agent';

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function summarizeTitle(text: string): string {
  const clean = text.replace(/^\/\w+\s*/, '').replace(/\s+/g, ' ').trim();
  if (!clean) return '新对话';
  return clean.length > 22 ? `${clean.slice(0, 22)}...` : clean;
}

export interface ConnectionStatus {
  state: 'checking' | 'ready' | 'offline';
  detail: string;
  health?: HealthResponse;
}

export function useWorkspace(onMemoryChanged?: () => void) {
  const [apiSettings, setApiSettings] = useState<ApiSettings>(() =>
    agentService.getSettings(),
  );
  const [connection, setConnection] = useState<ConnectionStatus>({
    state: 'checking',
    detail: '正在检查连接状态',
  });
  const [activeView, setActiveView] = useState<ActiveWorkspaceView>('chat');
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [pendingDraft, setPendingDraft] = useState<{
    text?: string;
    attachments?: AttachmentItem[];
    nonce: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<UiMessage[]>([]);
  const activeSessionRef = useRef<string | null>(null);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    activeSessionRef.current = activeSessionId;
  }, [activeSessionId]);

  const checkHealth = useCallback(async () => {
    setConnection({ state: 'checking', detail: '连接中...' });
    try {
      const health = await agentService.checkHealth();
      setConnection({
        state: 'ready',
        detail: health.modelConfigured ? '已连接' : '已连接 · 未配密钥',
        health,
      });
    } catch {
      setConnection({
        state: 'offline',
        detail: '未连接',
      });
    }
  }, []);

  const loadWorkspace = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await agentService.listSessions();
      setSessions(list);
      if (list.length > 0) {
        const firstId = list[0].id;
        setActiveSessionId(firstId);
        const loadedMessages = await agentService.getSessionMessages(firstId);
        setMessages(loadedMessages);
      } else {
        setActiveSessionId(null);
        setMessages([]);
      }
    } catch {
      setSessions([]);
      setActiveSessionId(null);
      setMessages([]);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void checkHealth();
    void loadWorkspace();
  }, [apiSettings.baseUrl, checkHealth, loadWorkspace]);

  const updateBaseUrl = useCallback((baseUrl: string) => {
    abortRef.current?.abort();
    setIsStreaming(false);
    const updated = agentService.updateSettings({ baseUrl });
    setApiSettings(updated);
  }, []);

  const selectSession = useCallback(async (id: string) => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setActiveSessionId(id);
    setActiveView('chat');
    try {
      const loaded = await agentService.getSessionMessages(id);
      setMessages(loaded);
    } catch {
      setMessages([]);
    }
  }, []);

  const createNewSession = useCallback(async () => {
    abortRef.current?.abort();
    setIsStreaming(false);
    try {
      const created = await agentService.createSession('新对话');
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setMessages([]);
      setActiveView('chat');
      return created;
    } catch {
      return null;
    }
  }, []);

  const deleteSession = useCallback(
    async (id: string) => {
      if (activeSessionRef.current === id) {
        abortRef.current?.abort();
        setIsStreaming(false);
      }
      try {
        await agentService.deleteSession(id);
      } catch {
        // Proceed with local removal even if live backend is offline
      }
      setSessions((prev) => {
        const remaining = prev.filter((item) => item.id !== id);
        if (activeSessionRef.current === id) {
          if (remaining.length > 0) {
            const nextId = remaining[0].id;
            setActiveSessionId(nextId);
            void agentService.getSessionMessages(nextId).then(setMessages).catch(() => {
              setMessages([]);
            });
          } else {
            setActiveSessionId(null);
            setMessages([]);
          }
        }
        return remaining;
      });
    },
    [],
  );

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const sendMessage = useCallback(
    async (rawText: string, attachments: AttachmentItem[] = []) => {
      const trimmed = rawText.trim();
      if (!trimmed && attachments.length === 0) return;
      if (isStreaming) return;

      let targetSessionId = activeSessionRef.current;
      if (!targetSessionId) {
        const created = await createNewSession();
        if (!created) return;
        targetSessionId = created.id;
      }

      const displayContent = trimmed || `已上传 ${attachments.length} 个附件，请帮我查看并总结。`;
      const attachmentContext = attachments
        .map((att) =>
          att.previewText
            ? `[附件：${att.name}]\n${att.previewText.slice(0, 1200)}`
            : `[附件：${att.name} (${Math.round(att.size / 1024)} KB)]`,
        )
        .join('\n\n');
      const payloadMessage = attachmentContext
        ? `${displayContent}\n\n${attachmentContext}`
        : displayContent;

      const userMsg: UiMessage = {
        id: makeLocalId('msg-u'),
        role: 'user',
        content: displayContent,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: new Date().toISOString(),
      };

      const assistantMsgId = makeLocalId('msg-a');
      const assistantMsg: UiMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        isStreaming: true,
        toolRuns: [],
      };

      const nextMessages = [...messagesRef.current, userMsg, assistantMsg];
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      setIsStreaming(true);

      const maybeTitle = summarizeTitle(displayContent);
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                title: s.title === '新对话' || s.messageCount === 0 ? maybeTitle : s.title,
                updatedAt: new Date().toISOString(),
                messageCount: nextMessages.length,
              }
            : s,
        ),
      );

      const controller = new AbortController();
      abortRef.current = controller;

      const patchAssistant = (updater: (msg: UiMessage) => UiMessage) => {
        setMessages((prev) => {
          const updated = prev.map((m) => (m.id === assistantMsgId ? updater(m) : m));
          messagesRef.current = updated;
          return updated;
        });
      };

      let memoryTouched = false;

      const handleEvent = (event: SseEvent) => {
        switch (event.type) {
          case 'thinking': {
            patchAssistant((msg) => {
              const nowMs = Date.now();
              const prevThinking = msg.thinking;
              return {
                ...msg,
                thinking: {
                  lines: [...(prevThinking?.lines ?? []), event.data.text],
                  startedAt: prevThinking?.startedAt ?? nowMs,
                  isStreaming: true,
                },
              };
            });
            break;
          }
          case 'tool_start': {
            const { callId, tool, args } = event.data;
            const tier = tool === 'write_file' || tool === 'run_bash' ? 'confirm' : 'auto';
            patchAssistant((msg) => {
              const existing = msg.toolRuns ?? [];
              const nextTool: ToolRunRecord = {
                callId,
                tool,
                tier,
                args,
                status: 'running',
                startedAt: Date.now(),
              };
              return {
                ...msg,
                toolRuns: [...existing, nextTool],
              };
            });
            break;
          }
          case 'confirm_request': {
            const { id, callId, tool, args, timeoutMs } = event.data;
            patchAssistant((msg) => {
              const runs = msg.toolRuns ?? [];
              const found = runs.some((r) => r.callId === callId);
              const confirmState = {
                id,
                callId,
                tool,
                args,
                timeoutMs,
                requestedAt: Date.now(),
              };
              const updatedRuns: ToolRunRecord[] = found
                ? runs.map((r) =>
                    r.callId === callId
                      ? { ...r, status: 'waiting_confirm', confirm: confirmState }
                      : r,
                  )
                : [
                    ...runs,
                    {
                      callId,
                      tool,
                      tier: 'confirm',
                      args,
                      status: 'waiting_confirm',
                      startedAt: Date.now(),
                      confirm: confirmState,
                    },
                  ];
              return { ...msg, toolRuns: updatedRuns };
            });
            break;
          }
          case 'tool_result': {
            const { callId, tool, ok, output } = event.data;
            if (tool === 'write_file' && ok) {
              memoryTouched = true;
            }
            patchAssistant((msg) => {
              const runs = (msg.toolRuns ?? []).map((r) => {
                if (r.callId !== callId) return r;
                const wasRejected =
                  !ok &&
                  (r.confirm?.decision === 'rejected' ||
                    r.confirm?.decision === 'timeout' ||
                    output.includes('拒绝') ||
                    output.includes('超时'));
                const finalConfirm = r.confirm
                  ? {
                      ...r.confirm,
                      submitting: false,
                      decision:
                        r.confirm.decision ??
                        (ok ? 'approved' : output.includes('超时') ? 'timeout' : 'rejected'),
                    }
                  : undefined;
                return {
                  ...r,
                  status: ok ? 'success' : wasRejected ? 'rejected' : 'error',
                  finishedAt: Date.now(),
                  output,
                  confirm: finalConfirm,
                } as ToolRunRecord;
              });
              return { ...msg, toolRuns: runs };
            });
            break;
          }
          case 'delta': {
            patchAssistant((msg) => ({
              ...msg,
              thinking: msg.thinking
                ? {
                    ...msg.thinking,
                    isStreaming: false,
                    finishedAt: msg.thinking.finishedAt ?? Date.now(),
                  }
                : undefined,
              content: msg.content + event.data.text,
            }));
            break;
          }
          case 'done': {
            patchAssistant((msg) => ({
              ...msg,
              isStreaming: false,
              steps: event.data.steps,
              thinking: msg.thinking
                ? {
                    ...msg.thinking,
                    isStreaming: false,
                    finishedAt: msg.thinking.finishedAt ?? Date.now(),
                  }
                : undefined,
            }));
            break;
          }
          case 'error': {
            patchAssistant((msg) => ({
              ...msg,
              isStreaming: false,
              errorMessage: event.data.message,
              thinking: msg.thinking
                ? {
                    ...msg.thinking,
                    isStreaming: false,
                    finishedAt: msg.thinking.finishedAt ?? Date.now(),
                  }
                : undefined,
            }));
            break;
          }
        }
      };

      try {
        await agentService.streamChat(
          targetSessionId,
          payloadMessage,
          handleEvent,
          controller.signal,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          patchAssistant((msg) => ({
            ...msg,
            isStreaming: false,
            content: msg.content || '已停止本次生成。',
            thinking: msg.thinking
              ? {
                  ...msg.thinking,
                  isStreaming: false,
                  finishedAt: msg.thinking.finishedAt ?? Date.now(),
                }
              : undefined,
          }));
        } else {
          const message =
            err instanceof Error
              ? err.message
              : '连接后端流式接口失败，请确认服务已启动。';
          patchAssistant((msg) => ({
            ...msg,
            isStreaming: false,
            errorMessage: message,
            thinking: msg.thinking
              ? {
                  ...msg.thinking,
                  isStreaming: false,
                  finishedAt: msg.thinking.finishedAt ?? Date.now(),
                }
              : undefined,
          }));
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
        if (memoryTouched) {
          onMemoryChanged?.();
        }
      }
    },
    [createNewSession, isStreaming, onMemoryChanged],
  );

  const respondConfirm = useCallback(async (confirmId: string, approved: boolean) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (!msg.toolRuns?.some((r) => r.confirm?.id === confirmId)) return msg;
        return {
          ...msg,
          toolRuns: msg.toolRuns.map((r) =>
            r.confirm?.id === confirmId
              ? {
                  ...r,
                  confirm: {
                    ...r.confirm,
                    submitting: true,
                    decision: approved ? 'approved' : 'rejected',
                  },
                }
              : r,
          ),
        };
      }),
    );

    try {
      await agentService.submitConfirm(confirmId, approved);
    } catch {
      setMessages((prev) =>
        prev.map((msg) => {
          if (!msg.toolRuns?.some((r) => r.confirm?.id === confirmId)) return msg;
          return {
            ...msg,
            toolRuns: msg.toolRuns.map((r) =>
              r.confirm?.id === confirmId && r.confirm
                ? {
                    ...r,
                    confirm: {
                      ...r.confirm,
                      submitting: false,
                      decision: undefined,
                    },
                  }
                : r,
            ),
          };
        }),
      );
    }
  }, []);

  const regenerateLast = useCallback(() => {
    if (isStreaming) return;
    const current = messagesRef.current;
    const lastUserIndex = [...current].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIndex === -1) return;
    const actualIndex = current.length - 1 - lastUserIndex;
    const lastUser = current[actualIndex];
    const trimmedHistory = current.slice(0, actualIndex);
    setMessages(trimmedHistory);
    messagesRef.current = trimmedHistory;
    void sendMessage(lastUser.content, lastUser.attachments ?? []);
  }, [isStreaming, sendMessage]);

  const queueDraft = useCallback((text?: string, attachments?: AttachmentItem[]) => {
    setActiveView('chat');
    setPendingDraft({
      text,
      attachments,
      nonce: Date.now(),
    });
  }, []);

  const clearDraft = useCallback(() => {
    setPendingDraft(null);
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  return {
    apiSettings,
    connection,
    activeView,
    setActiveView,
    sessions,
    activeSession,
    activeSessionId,
    messages,
    isStreaming,
    loadingSessions,
    pendingDraft,
    updateBaseUrl,
    checkHealth,
    selectSession,
    createNewSession,
    deleteSession,
    sendMessage,
    stopStreaming,
    respondConfirm,
    regenerateLast,
    queueDraft,
    clearDraft,
  };
}
