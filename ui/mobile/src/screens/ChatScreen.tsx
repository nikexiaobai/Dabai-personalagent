import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowUp, Check, Clock, Menu, Play, ShieldAlert, Sparkles, Square, SquarePen, X } from 'lucide-react-native';
import type { AgentProfile, ApprovalRequest, PromptMode, SessionDetail } from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { MessageItem } from '../components/MessageItem';
import { colors } from '../theme';

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在 E2B 云沙箱执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前环境' },
  { title: '查询长期记忆', desc: '体验 OpenViking 分层记忆', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '只读扫描当前项目目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

export interface MobileToast {
  id: string;
  avatar: string;
  title: string;
  preview: string;
  sessionId: string;
}

interface ChatScreenProps {
  session: SessionDetail | null;
  agent?: AgentProfile | null;
  toast?: MobileToast | null;
  loading: boolean;
  errorBanner: string | null;
  onOpenMenu: () => void;
  onNewChat: () => void;
  onRetry: () => void;
  onSend: (text: string, mode?: PromptMode) => void;
  onAbort: () => void;
  onTriggerAgent?: () => void;
  onResolveApproval?: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
  onOpenToast?: (sessionId: string) => void;
  onDismissToast?: () => void;
}

function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: ApprovalRequest;
  onResolve: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  const act = async (decision: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(decision);
    try {
      await onResolve(approval.id, decision);
    } finally {
      setBusy(null);
    }
  };

  const previewText =
    approval.toolName === 'write_workspace_file' && typeof approval.args.content === 'string'
      ? `路径：${String(approval.args.path ?? '')}\n\n${approval.args.content.slice(0, 500)}${approval.args.content.length > 500 ? '\n…' : ''}`
      : JSON.stringify(approval.args, null, 2);

  return (
    <View style={styles.approvalCard}>
      <View style={styles.approvalHead}>
        <View style={styles.approvalTitleRow}>
          <ShieldAlert size={15} color="#b45309" />
          <Text style={styles.approvalTitle}>需要确认高危操作（{approval.riskTier}）</Text>
        </View>
        <Text style={styles.approvalHash}>#{approval.argsHash.slice(0, 8)}</Text>
      </View>
      <Text style={styles.approvalSummary}>{approval.summary}</Text>
      <View style={styles.approvalArgsBox}>
        <Text selectable style={styles.approvalArgsText}>
          {previewText}
        </Text>
      </View>
      <View style={styles.approvalActions}>
        <Pressable
          disabled={busy !== null}
          onPress={() => void act('reject')}
          style={[styles.approvalRejectBtn, busy !== null && styles.btnDisabled]}
        >
          <X size={13} color={colors.inkSecondary} />
          <Text style={styles.approvalRejectText}>{busy === 'reject' ? '处理中...' : '拒绝'}</Text>
        </Pressable>
        <Pressable
          disabled={busy !== null}
          onPress={() => void act('approve')}
          style={[styles.approvalApproveBtn, busy !== null && styles.btnDisabled]}
        >
          <Check size={13} color={colors.white} />
          <Text style={styles.approvalApproveText}>{busy === 'approve' ? '执行中...' : '仅本次批准'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function ChatScreen({
  session,
  agent,
  toast,
  loading,
  errorBanner,
  onOpenMenu,
  onNewChat,
  onRetry,
  onSend,
  onAbort,
  onTriggerAgent,
  onResolveApproval,
  onOpenToast,
  onDismissToast,
}: ChatScreenProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const listRef = useRef<FlatList>(null);

  const isRole = Boolean(agent && !agent.isDefault);
  const isRunning = session?.status === 'running';
  const pendingApproval = session?.pendingApproval ?? null;
  const messages = session?.messages ?? [];
  const lastMsg = messages[messages.length - 1];

  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
    }
  }, [messages.length, lastMsg?.content, lastMsg?.toolCalls?.length, pendingApproval?.id]);

  const submit = (text: string) => {
    if (!text.trim() || pendingApproval) return;
    onSend(text.trim(), isRunning ? mode : undefined);
    setInput('');
  };

  const scheduleLabel = agent?.schedule?.enabled
    ? agent.schedule.repeat === 'interval'
      ? `每 ${agent.schedule.intervalMinutes || 60} 分钟提醒`
      : `${agent.schedule.repeat === 'weekdays' ? '工作日' : '每天'} ${agent.schedule.time}`
    : '未开启定时提醒';

  const showThinking =
    isRunning &&
    (lastMsg?.role !== 'assistant' || (!lastMsg.content && !lastMsg.toolCalls?.length));

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {/* Top Bar */}
      <View style={styles.topbar}>
        <Pressable onPress={onOpenMenu} style={styles.topBtn} hitSlop={8}>
          <Menu size={20} color={colors.inkSecondary} />
        </Pressable>
        <Text numberOfLines={1} style={styles.topTitle}>
          {isRole && agent ? agent.name : !session || messages.length === 0 ? '新对话' : session.title}
        </Text>
        <Pressable onPress={onNewChat} style={styles.topBtn} hitSlop={8}>
          <SquarePen size={18} color={colors.inkSecondary} />
        </Pressable>
      </View>

      {toast ? (
        <Pressable
          onPress={() => onOpenToast?.(toast.sessionId)}
          style={styles.toastBanner}
        >
          <AgentAvatar avatar={toast.avatar} size={28} />
          <View style={styles.toastBody}>
            <Text numberOfLines={1} style={styles.toastTitle}>
              {toast.title}
            </Text>
            <Text numberOfLines={1} style={styles.toastPreview}>
              {toast.preview}
            </Text>
          </View>
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onDismissToast?.();
            }}
            hitSlop={10}
          >
            <X size={14} color={colors.inkMuted} />
          </Pressable>
        </Pressable>
      ) : null}

      {isRole && agent ? (
        <View style={styles.roleBanner}>
          <View style={styles.roleBannerLeft}>
            <AgentAvatar avatar={agent.avatar} size={32} />
            <View style={styles.roleBannerMeta}>
              <Text numberOfLines={1} style={styles.roleBannerSub}>
                {agent.tagline || '专职助手'}
              </Text>
              <View style={styles.roleBannerSchedRow}>
                <Clock size={11} color={colors.accentWarm} />
                <Text style={styles.roleBannerSched}>{scheduleLabel}</Text>
              </View>
            </View>
          </View>
          {onTriggerAgent ? (
            <Pressable
              disabled={isRunning}
              onPress={onTriggerAgent}
              style={[styles.roleTriggerBtn, isRunning && styles.btnDisabled]}
            >
              <Play size={11} color={colors.white} />
              <Text style={styles.roleTriggerText}>试跑</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {errorBanner ? (
        <Pressable onPress={onRetry} style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorBanner}（点此重试或去左上角改地址）</Text>
        </Pressable>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {loading && !session ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.inkMuted} />
            <Text style={styles.loadingText}>正在连接 Dabai Brain...</Text>
          </View>
        ) : messages.length === 0 ? (
          <View style={styles.emptyWrap}>
            {isRole && agent ? (
              <>
                <AgentAvatar avatar={agent.avatar} size={68} />
                <Text style={styles.greeting}>{agent.name}</Text>
                <Text style={styles.subtitle}>
                  {agent.tagline || '这是一个专为单一任务定制的专项助手。'}
                </Text>
                {onTriggerAgent ? (
                  <Pressable
                    disabled={isRunning}
                    onPress={onTriggerAgent}
                    style={[styles.roleHeroCta, isRunning && styles.btnDisabled]}
                  >
                    <Play size={14} color={colors.white} />
                    <Text style={styles.roleHeroCtaText}>立即试跑一次</Text>
                  </Pressable>
                ) : null}
              </>
            ) : (
              <>
                <View style={styles.heroWrap}>
                  <AgentAvatar avatar="dabai" size={68} />
                </View>
                <Text style={styles.greeting}>你好，今天想处理点什么？</Text>
                <Text style={styles.subtitle}>手机与电脑共用 SQLite 会话，运行中随时可插话。</Text>

                <View style={styles.prompts}>
                  {QUICK_PROMPTS.map((item) => (
                    <Pressable
                      key={item.title}
                      onPress={() => submit(item.prompt)}
                      style={({ pressed }) => [styles.promptCard, pressed && { opacity: 0.78 }]}
                    >
                      <View style={styles.promptTop}>
                        <Text style={styles.promptTitle}>{item.title}</Text>
                        <Sparkles size={13} color={colors.accentWarm} />
                      </View>
                      <Text style={styles.promptDesc}>{item.desc}</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(m) => m.id}
            contentContainerStyle={styles.listContent}
            keyboardDismissMode="interactive"
            renderItem={({ item, index }) => (
              <MessageItem
                message={item}
                agent={agent}
                streaming={
                  item.role === 'assistant' &&
                  Boolean(isRunning) &&
                  index === messages.length - 1 &&
                  item.content.length > 0
                }
              />
            )}
            ListFooterComponent={
              <>
                {pendingApproval && onResolveApproval ? (
                  <ApprovalCard approval={pendingApproval} onResolve={onResolveApproval} />
                ) : null}
                {showThinking ? (
                  <View style={styles.thinkingRow}>
                    <AgentAvatar avatar={agent?.avatar ?? 'dabai'} size={28} rounded />
                    <ActivityIndicator size="small" color={colors.inkMuted} />
                    <Text style={styles.thinkingText}>正在思考...</Text>
                  </View>
                ) : null}
              </>
            }
          />
        )}

        {/* Composer Footer */}
        <View style={styles.footer}>
          {session?.queue?.length ? (
            <View style={styles.queueWrap}>
              {session.queue.map((q) => (
                <View key={q.id} style={styles.queueItem}>
                  <Text
                    style={[
                      styles.queueBadge,
                      q.mode === 'follow_up' && styles.queueBadgeFollow,
                    ]}
                  >
                    {q.mode === 'steer' ? 'Steer' : 'Follow-up'}
                  </Text>
                  <Text numberOfLines={1} style={styles.queueText}>
                    {q.content}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {isRunning ? (
            <View style={styles.runningBar}>
              <Text style={styles.runningHint}>运行中可插话：</Text>
              <View style={styles.modeSwitch}>
                <Pressable
                  onPress={() => setMode('steer')}
                  style={[styles.modeBtn, mode === 'steer' && styles.modeBtnActive]}
                >
                  <Text style={[styles.modeText, mode === 'steer' && styles.modeTextActive]}>
                    纠偏 Steer
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setMode('follow_up')}
                  style={[styles.modeBtn, mode === 'follow_up' && styles.modeBtnActive]}
                >
                  <Text style={[styles.modeText, mode === 'follow_up' && styles.modeTextActive]}>
                    排队 Follow-up
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <View style={styles.composer}>
            <TextInput
              editable={!pendingApproval}
              value={input}
              onChangeText={setInput}
              multiline
              placeholder={
                pendingApproval
                  ? '请先确认上方待审批的高危操作...'
                  : isRunning
                    ? mode === 'steer'
                      ? '输入纠偏指令，本步后立刻生效...'
                      : '输入排队任务，本轮完成后执行...'
                    : isRole && agent
                      ? `给「${agent.name}」发消息...`
                      : '给 Dabai 发消息...'
              }
              placeholderTextColor={colors.inkFaint}
              style={styles.input}
            />
            {isRunning ? (
              <Pressable onPress={onAbort} style={styles.stopBtn}>
                <Square size={13} color={colors.inkPrimary} fill={colors.inkPrimary} />
              </Pressable>
            ) : null}
            <Pressable
              disabled={!input.trim() || Boolean(pendingApproval)}
              onPress={() => submit(input)}
              style={[styles.sendBtn, (!input.trim() || Boolean(pendingApproval)) && styles.sendBtnDisabled]}
            >
              <ArrowUp size={17} color={input.trim() && !pendingApproval ? colors.white : colors.inkFaint} />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  flex: {
    flex: 1,
  },
  topbar: {
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(28, 25, 23, 0.05)',
  },
  topBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  topTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '500',
    color: colors.inkPrimary,
    marginHorizontal: 8,
  },
  errorBanner: {
    backgroundColor: colors.dangerBg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#fecaca',
  },
  errorText: {
    fontSize: 12,
    color: colors.danger,
    textAlign: 'center',
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 13.5,
    color: colors.inkMuted,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  heroWrap: {
    padding: 4,
    borderRadius: 24,
    backgroundColor: colors.accentWarmSoft,
  },
  heroAvatar: {
    width: 68,
    height: 68,
    borderRadius: 20,
  },
  greeting: {
    marginTop: 16,
    fontSize: 20,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 13.5,
    color: colors.inkMuted,
    textAlign: 'center',
  },
  prompts: {
    width: '100%',
    marginTop: 22,
    gap: 10,
  },
  promptCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  promptTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  promptTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  promptDesc: {
    marginTop: 4,
    fontSize: 12.5,
    color: colors.inkMuted,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 20,
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 16,
  },
  thinkingAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  thinkingText: {
    fontSize: 13,
    color: colors.inkMuted,
  },
  footer: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 10,
    backgroundColor: colors.canvas,
  },
  queueWrap: {
    gap: 5,
    marginBottom: 6,
  },
  queueItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  queueBadge: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.accentWarm,
    backgroundColor: colors.accentWarmSoft,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  queueBadgeFollow: {
    color: colors.inkSecondary,
    backgroundColor: colors.userBubble,
  },
  queueText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  runningBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  runningHint: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: colors.userBubble,
    borderRadius: 999,
    padding: 2,
    gap: 2,
  },
  modeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  modeBtnActive: {
    backgroundColor: colors.surface,
  },
  modeText: {
    fontSize: 11.5,
    color: colors.inkSecondary,
  },
  modeTextActive: {
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 24,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    fontSize: 15.5,
    lineHeight: 22,
    color: colors.inkPrimary,
    paddingVertical: 4,
  },
  stopBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.userBubble,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.inkPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    backgroundColor: 'rgba(28, 25, 23, 0.08)',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 12,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 14,
  },
  toastBody: {
    flex: 1,
    gap: 2,
  },
  toastTitle: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  toastPreview: {
    fontSize: 11.5,
    color: colors.inkSecondary,
  },
  roleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  roleBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
  },
  roleBannerMeta: {
    flex: 1,
    gap: 2,
  },
  roleBannerSub: {
    fontSize: 12,
    color: colors.inkSecondary,
  },
  roleBannerSchedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  roleBannerSched: {
    fontSize: 11,
    color: colors.accentWarm,
  },
  roleTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  roleTriggerText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.white,
  },
  roleHeroCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 18,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  roleHeroCtaText: {
    fontSize: 13.5,
    fontWeight: '500',
    color: colors.white,
  },
  approvalCard: {
    marginBottom: 18,
    padding: 13,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'rgba(217, 119, 6, 0.35)',
    borderRadius: 16,
    gap: 8,
  },
  approvalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  approvalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  approvalTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#b45309',
  },
  approvalHash: {
    fontSize: 11,
    color: colors.inkMuted,
    fontFamily: 'monospace',
  },
  approvalSummary: {
    fontSize: 13.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  approvalArgsBox: {
    backgroundColor: colors.canvas,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    padding: 9,
    maxHeight: 160,
  },
  approvalArgsText: {
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.inkSecondary,
    fontFamily: 'monospace',
  },
  approvalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 2,
  },
  approvalRejectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  approvalRejectText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  approvalApproveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  approvalApproveText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.white,
  },
});
