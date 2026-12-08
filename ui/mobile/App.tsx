import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type {
  AgentProfile,
  PromptAttachmentInput,
  PromptMode,
  ScreenLeaseState,
  SessionDetail,
  SessionSummary,
  TaskItem,
  WechatBotStatus,
} from '@dabai/shared';
import {
  abortSession,
  createSession,
  deleteSession,
  getConnectionConfig,
  getScreenLease,
  getSession,
  getWechatStatus,
  listAgents,
  listSessions,
  listTasks,
  loadConnectionConfig,
  markAgentRead,
  preemptScreenLease,
  resolveApproval,
  resumeScreenLease,
  saveConnectionConfig,
  sendPrompt,
  subscribeGlobalEvents,
  subscribeSession,
  triggerAgent,
} from './src/api/client';
import { BottomTabBar, type MobileTabKey } from './src/components/BottomTabBar';
import { ModelSettingsModal } from './src/components/ModelSettingsModal';
import { SessionDrawer } from './src/components/SessionDrawer';
import { AgentsScreen } from './src/screens/AgentsScreen';
import { ChatScreen, type MobileToast } from './src/screens/ChatScreen';
import { MemoryScreen } from './src/screens/MemoryScreen';
import { TasksScreen } from './src/screens/TasksScreen';
import { ToolsScreen } from './src/screens/ToolsScreen';
import { colors } from './src/theme';

function MainApp() {
  const [configReady, setConfigReady] = useState(false);
  const [serverUrl, setServerUrl] = useState(getConnectionConfig().baseUrl);
  const [ownerToken, setOwnerToken] = useState('');

  const [tab, setTab] = useState<MobileTabKey>('chat');
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [screenLease, setScreenLease] = useState<ScreenLeaseState | null>(null);
  const [wechatStatus, setWechatStatus] = useState<WechatBotStatus | null>(null);

  const [activeId, setActiveId] = useState<string | undefined>();
  const [active, setActive] = useState<SessionDetail | null>(null);
  const [toast, setToast] = useState<MobileToast | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  const bootstrapAll = useCallback(async () => {
    setLoading(true);
    try {
      const [agentList, sessionList, taskList, lease, wx] = await Promise.all([
        listAgents(),
        listSessions(),
        listTasks().catch(() => [] as TaskItem[]),
        getScreenLease().catch(() => null),
        getWechatStatus().catch(() => null),
      ]);
      const mainSessions = sessionList.filter((s) => !s.isWorker);
      const ensured = mainSessions.length ? sessionList : [await createSession(), ...sessionList];
      setAgents(agentList);
      setSessions(ensured);
      setTasks(taskList);
      if (lease) setScreenLease(lease);
      if (wx) setWechatStatus(wx);

      const defaultSession =
        ensured.find((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker) ?? ensured[0];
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
      const [agentList, sessionList, taskList] = await Promise.all([
        listAgents(),
        listSessions(),
        listTasks().catch(() => [] as TaskItem[]),
      ]);
      setAgents(agentList);
      if (sessionList.length) setSessions(sessionList);
      setTasks(taskList);
    } catch {
      // ignore transient reconnect error
    }
  }, []);

  useEffect(() => {
    void loadConnectionConfig().then((cfg) => {
      setServerUrl(cfg.baseUrl);
      setOwnerToken(cfg.token);
      setConfigReady(true);
    });
  }, []);

  useEffect(() => {
    if (configReady) void bootstrapAll();
  }, [configReady, serverUrl, ownerToken, bootstrapAll]);

  // 监听 App 切回前台，自动触发重连拉最新快照
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setReconnectTick((n) => n + 1);
      }
    });
    return () => sub.remove();
  }, []);

  // 全局 SSE（提醒 / L3 审批 / 角色 / 任务 / 屏幕控制权 / 微信状态）
  useEffect(() => {
    if (!configReady) return;
    return subscribeGlobalEvents((ev) => {
      if (ev.type === 'screen_lease_changed') {
        setScreenLease(ev.lease);
        return;
      }
      if (ev.type === 'wechat_status_changed') {
        setWechatStatus(ev.status);
        void listSessions().then((s) => s.length && setSessions(s)).catch(() => {});
        return;
      }
      if (ev.type === 'tasks_changed') {
        void listTasks().then(setTasks).catch(() => {});
        void listSessions().then((s) => s.length && setSessions(s)).catch(() => {});
        return;
      }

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
    if (!activeId || tab !== 'chat') return;
    const bound = agents.find((a) => a.sessionId === activeId && a.unreadCount > 0);
    if (!bound) return;
    void markAgentRead(bound.id)
      .then(() => {
        setAgents((prev) => prev.map((a) => (a.id === bound.id ? { ...a, unreadCount: 0 } : a)));
      })
      .catch(() => {});
  }, [activeId, agents, tab]);

  // 订阅当前会话的 Pi Durable SSE 流
  useEffect(() => {
    if (!configReady || !activeId) return;

    return subscribeSession(
      activeId,
      (ev) => {
        if (ev.type === 'session') {
          setError(null);
          setActive(ev.session);
          if (ev.session.screenLease) setScreenLease(ev.session.screenLease);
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

  const openSession = useCallback((sessionId: string) => {
    setActiveId(sessionId);
    setTab('chat');
    setToast(null);
  }, []);

  const handleCreate = async () => {
    try {
      const created = await createSession();
      setSessions((prev) => [created, ...prev]);
      setActiveId(created.id);
      setTab('chat');
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建会话失败');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      setError(null);
      await deleteSession(id);
      const rest = sessions.filter((s) => s.id !== id);
      const mainRest = rest.filter((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker);
      if (!mainRest.length) {
        const fresh = await createSession();
        setSessions([fresh, ...rest]);
        if (id === activeId) setActiveId(fresh.id);
        return;
      }
      setSessions(rest);
      if (id === activeId) setActiveId(mainRest[0].id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除会话失败');
    }
  };

  const handleSend = async (
    text: string,
    mode?: PromptMode,
    attachments?: PromptAttachmentInput[],
  ) => {
    if (!activeId) return;
    try {
      setError(null);
      await sendPrompt(activeId, { content: text, mode, attachments });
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
      if (activeId) {
        const latest = await getSession(activeId).catch(() => null);
        if (latest) setActive(latest);
      }
    }
  };

  const handlePreemptScreen = async () => {
    try {
      const lease = await preemptScreenLease('通过移动端点击接管暂停电脑操控');
      setScreenLease(lease);
    } catch (e) {
      setError(e instanceof Error ? e.message : '接管暂停失败');
    }
  };

  const handleResumeScreen = async (sessionId?: string) => {
    try {
      const res = await resumeScreenLease(sessionId);
      setScreenLease(res.lease);
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复控制权失败');
    }
  };

  const handleSaveConfig = async (url: string, token: string) => {
    await saveConnectionConfig(url, token);
    const next = getConnectionConfig();
    setServerUrl(next.baseUrl);
    setOwnerToken(next.token);
    setActive(null);
  };

  const dabaiAgent = agents.find((a) => a.isDefault || a.id === 'dabai') ?? null;
  const activeAgent = active
    ? active.agentId && active.agentId !== 'dabai'
      ? (agents.find((a) => a.id === active.agentId) ?? null)
      : dabaiAgent
    : dabaiAgent;

  const taskDot = useMemo<'red' | 'amber' | undefined>(() => {
    if (tasks.some((t) => t.status === 'needs_human')) return 'red';
    if (tasks.some((t) => t.status === 'working')) return 'amber';
    return undefined;
  }, [tasks]);

  const unreadAgentsCount = useMemo(
    () => agents.reduce((acc, a) => acc + (a.isDefault ? 0 : a.unreadCount || 0), 0),
    [agents],
  );

  return (
    <View style={styles.root}>
      <StatusBar style="dark" backgroundColor={colors.canvas} />
      <SafeAreaView style={styles.main} edges={['top']}>
        {tab === 'chat' ? (
          <ChatScreen
            key={activeId ?? 'empty'}
            session={active?.id === activeId ? active : null}
            agent={activeAgent}
            screenLease={screenLease}
            toast={toast}
            loading={loading}
            errorBanner={error}
            onOpenMenu={() => setDrawerOpen(true)}
            onNewChat={() => void handleCreate()}
            onRetry={() => {
              setReconnectTick((n) => n + 1);
              void bootstrapAll();
            }}
            onSend={(t, m, att) => void handleSend(t, m, att)}
            onAbort={() => {
              if (activeId) {
                void abortSession(activeId).catch((e) =>
                  setError(e instanceof Error ? e.message : '停止任务失败'),
                );
              }
            }}
            onTriggerAgent={
              activeAgent && !activeAgent.isDefault
                ? () => void handleTriggerAgent(activeAgent)
                : undefined
            }
            onResolveApproval={handleResolveApproval}
            onPreemptScreen={handlePreemptScreen}
            onResumeScreen={handleResumeScreen}
            onOpenToast={openSession}
            onDismissToast={() => setToast(null)}
          />
        ) : tab === 'tasks' ? (
          <TasksScreen
            tasks={tasks}
            onRefresh={refreshQuietly}
            onOpenSession={openSession}
          />
        ) : tab === 'agents' ? (
          <AgentsScreen
            agents={agents}
            onRefresh={refreshQuietly}
            onOpenSession={openSession}
          />
        ) : tab === 'memory' ? (
          <MemoryScreen agents={agents} />
        ) : (
          <ToolsScreen
            wechatStatus={wechatStatus}
            onWechatStatusChange={setWechatStatus}
            onOpenModelSettings={() => setModelSettingsOpen(true)}
            onOpenSession={openSession}
          />
        )}
      </SafeAreaView>

      <BottomTabBar
        activeTab={tab}
        onChange={setTab}
        taskDot={taskDot}
        unreadAgentsCount={unreadAgentsCount}
        wechatConnected={Boolean(wechatStatus?.connected)}
      />

      <SessionDrawer
        visible={drawerOpen}
        agents={agents}
        sessions={sessions}
        activeId={activeId}
        serverUrl={serverUrl}
        ownerToken={ownerToken}
        onClose={() => setDrawerOpen(false)}
        onSelect={openSession}
        onCreate={() => void handleCreate()}
        onDelete={(id) => void handleDelete(id)}
        onSaveConfig={(u, t) => void handleSaveConfig(u, t)}
        onOpenModelSettings={() => setModelSettingsOpen(true)}
      />

      <ModelSettingsModal
        visible={modelSettingsOpen}
        onClose={() => setModelSettingsOpen(false)}
      />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MainApp />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  main: {
    flex: 1,
  },
});
