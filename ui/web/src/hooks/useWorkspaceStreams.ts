import { useCallback, useEffect, useState } from 'react';
import type {
  AgentProfile,
  ScreenLeaseState,
  SessionDetail,
  SessionSummary,
  TaskItem,
} from '@dabai/shared';
import {
  UnauthorizedError,
  createSession,
  getOwnerToken,
  getScreenLease,
  listAgents,
  listSessions,
  listTasks,
  markAgentRead,
  setOwnerToken,
  subscribeGlobalEvents,
  subscribeSession,
} from '../api/chat';
import type { ToastNotice } from '../components/ToastBanner';

/**
 * 统一管理 Web 端工作区初始加载、鉴权状态、全局 SSE 与当前会话 SSE 实时同步
 */
export function useWorkspaceStreams(options: {
  activeId?: string;
  onNavigateSession: (sessionId: string) => void;
}) {
  const { activeId, onNavigateSession } = options;
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [tokenInput, setTokenInput] = useState(() => getOwnerToken());
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [screenLease, setScreenLease] = useState<ScreenLeaseState | null>(null);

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
            onNavigateSession(ev.sessionId);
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
  }, [authRequired, refreshAll, onNavigateSession]);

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

  return {
    agents,
    sessions,
    setSessions,
    tasks,
    setTasks,
    loading,
    active,
    error,
    setError,
    authRequired,
    tokenInput,
    setTokenInput,
    toast,
    setToast,
    screenLease,
    setScreenLease,
    refreshAll,
    handleSubmitToken,
  };
}
