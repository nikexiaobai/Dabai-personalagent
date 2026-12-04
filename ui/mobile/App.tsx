import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { AgentProfile, PromptMode, SessionDetail, SessionSummary } from '@dabai/shared';
import {
  abortSession,
  createSession,
  deleteSession,
  getConnectionConfig,
  listAgents,
  listSessions,
  loadConnectionConfig,
  markAgentRead,
  resolveApproval,
  saveConnectionConfig,
  sendPrompt,
  subscribeGlobalEvents,
  subscribeSession,
  triggerAgent,
} from './src/api/client';
import { SessionDrawer } from './src/components/SessionDrawer';
import { ChatScreen, type MobileToast } from './src/screens/ChatScreen';

export default function App() {
  const [configReady, setConfigReady] = useState(false);
  const [serverUrl, setServerUrl] = useState(getConnectionConfig().baseUrl);
  const [ownerToken, setOwnerToken] = useState('');
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [toast, setToast] = useState<MobileToast | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  const bootstrapSessions = useCallback(async () => {
    setLoading(true);
    try {
      const [agentList, sessionList] = await Promise.all([listAgents(), listSessions()]);
      const ensured = sessionList.length ? sessionList : [await createSession()];
      setAgents(agentList);
      setSessions(ensured);
      const defaultSession = ensured.find((s) => !s.agentId || s.agentId === 'dabai') ?? ensured[0];
      setActiveId((prev) => (prev && ensured.some((s) => s.id === prev) ? prev : defaultSession.id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法连接 Brain 服务');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshQuietly = useCallback(async () => {
    try {
      const [agentList, sessionList] = await Promise.all([listAgents(), listSessions()]);
      setAgents(agentList);
      if (sessionList.length) setSessions(sessionList);
    } catch {
      // ignore transient reconnect error
    }
  }, []);

  // 启动先加载持久化 Server 地址，再拉会话列表
  useEffect(() => {
    void loadConnectionConfig().then((cfg) => {
      setServerUrl(cfg.baseUrl);
      setOwnerToken(cfg.token);
      setConfigReady(true);
    });
  }, []);

  useEffect(() => {
    if (configReady) void bootstrapSessions();
  }, [configReady, serverUrl, ownerToken, bootstrapSessions]);

  // 监听 App 切回前台（如从微信/锁屏切回），自动触发重连拉最新 SQLite 快照
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setReconnectTick((n) => n + 1);
      }
    });
    return () => sub.remove();
  }, []);

  // 订阅全局事件流（定时主动提醒 / L3 审批请求 / 角色列表变化）
  useEffect(() => {
    if (!configReady) return;
    return subscribeGlobalEvents((ev) => {
      void refreshQuietly();
      if (ev.type === 'agent_notification') {
        const id = `${ev.agentId}-${ev.createdAt}`;
        setToast({
          id,
          avatar: ev.avatar,
          title: `${ev.agentName} 发来新提醒`,
          preview: ev.preview,
          sessionId: ev.sessionId,
        });
        setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 6500);
      } else if (ev.type === 'approval_requested') {
        const id = `apr-${ev.approvalId}`;
        setToast({
          id,
          avatar: ev.avatar,
          title: `${ev.agentName} 等待你审批（L3）`,
          preview: ev.summary,
          sessionId: ev.sessionId,
        });
        setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 8000);
      }
    });
  }, [configReady, serverUrl, ownerToken, reconnectTick, refreshQuietly]);

  // 进入有未读的专项助手会话时自动清零未读红点
  useEffect(() => {
    if (!activeId) return;
    const bound = agents.find((a) => a.sessionId === activeId && a.unreadCount > 0);
    if (!bound) return;
    void markAgentRead(bound.id).then(() => {
      setAgents((prev) => prev.map((a) => (a.id === bound.id ? { ...a, unreadCount: 0 } : a)));
    });
  }, [activeId, agents]);

  // 订阅当前会话的 Pi Durable SSE 流
  useEffect(() => {
    if (!configReady || !activeId) return;

    return subscribeSession(
      activeId,
      (ev) => {
        if (ev.type === 'session') {
          setError(null);
          setActive(ev.session);
          setSessions((prev) =>
            prev.map((s) =>
              s.id === ev.session.id
                ? {
                    ...s,
                    title: ev.session.title,
                    status: ev.session.status,
                    updatedAt: ev.session.updatedAt,
                  }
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
      },
      (msg) => setError(msg),
    );
  }, [configReady, activeId, serverUrl, ownerToken, reconnectTick]);

  const handleCreate = async () => {
    try {
      const created = await createSession();
      setSessions((prev) => [created, ...prev]);
      setActiveId(created.id);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建会话失败');
    }
  };

  const handleDelete = async (id: string) => {
    await deleteSession(id);
    const rest = sessions.filter((s) => s.id !== id);
    if (!rest.length) {
      const fresh = await createSession();
      setSessions([fresh]);
      setActiveId(fresh.id);
      return;
    }
    setSessions(rest);
    if (id === activeId) setActiveId(rest[0].id);
  };

  const handleSend = async (text: string, mode?: PromptMode) => {
    if (!activeId) return;
    try {
      setError(null);
      await sendPrompt(activeId, { content: text, mode });
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    }
  };

  const handleTriggerAgent = async (agent: AgentProfile) => {
    try {
      setError(null);
      await triggerAgent(agent.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '试跑触发失败');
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

  const activeAgent = active ? (agents.find((a) => a.id === active.agentId) ?? null) : null;

  const handleSaveConfig = async (url: string, token: string) => {
    await saveConnectionConfig(url, token);
    const next = getConnectionConfig();
    setServerUrl(next.baseUrl);
    setOwnerToken(next.token);
    setActive(null);
  };

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" backgroundColor="#faf9f6" />
      <ChatScreen
        session={active?.id === activeId ? active : null}
        agent={activeAgent}
        toast={toast}
        loading={loading}
        errorBanner={error}
        onOpenMenu={() => setDrawerOpen(true)}
        onNewChat={() => void handleCreate()}
        onRetry={() => {
          setReconnectTick((n) => n + 1);
          void bootstrapSessions();
        }}
        onSend={(t, m) => void handleSend(t, m)}
        onAbort={() => activeId && void abortSession(activeId)}
        onTriggerAgent={
          activeAgent && !activeAgent.isDefault
            ? () => void handleTriggerAgent(activeAgent)
            : undefined
        }
        onResolveApproval={handleResolveApproval}
        onOpenToast={(sid) => {
          setActiveId(sid);
          setToast(null);
        }}
        onDismissToast={() => setToast(null)}
      />
      <SessionDrawer
        visible={drawerOpen}
        agents={agents}
        sessions={sessions}
        activeId={activeId}
        serverUrl={serverUrl}
        ownerToken={ownerToken}
        onClose={() => setDrawerOpen(false)}
        onSelect={setActiveId}
        onCreate={() => void handleCreate()}
        onDelete={(id) => void handleDelete(id)}
        onSaveConfig={(u, t) => void handleSaveConfig(u, t)}
      />
    </SafeAreaProvider>
  );
}
