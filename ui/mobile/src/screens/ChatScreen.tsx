import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import {
  ArrowUp,
  Camera,
  Check,
  Clock,
  FileText,
  Hand,
  Image as ImageIcon,
  Menu,
  Paperclip,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  SquarePen,
  X,
} from 'lucide-react-native';
import type {
  AgentProfile,
  ApprovalRequest,
  Message,
  PromptAttachmentInput,
  PromptMode,
  ScreenLeaseState,
  SessionDetail,
} from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { MessageItem } from '../components/MessageItem';
import { ToolActivityGroup, type ActivityStep } from '../components/ToolActivityGroup';
import { colors } from '../theme';

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在 E2B 云沙箱执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前环境' },
  { title: '查询长期记忆', desc: '体验分层个人长期记忆', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看待办与任务', desc: '列出当前待办并帮我规划优先级', prompt: '帮我查看一下我当前的待办和后台任务进度' },
];

export interface MobileToast {
  id: string;
  avatar: string;
  title: string;
  preview: string;
  sessionId: string;
}

interface PendingAttachment extends PromptAttachmentInput {
  localId: string;
  previewUri?: string;
  isImage: boolean;
}

interface ChatScreenProps {
  session: SessionDetail | null;
  agent?: AgentProfile | null;
  screenLease?: ScreenLeaseState | null;
  toast?: MobileToast | null;
  loading: boolean;
  errorBanner: string | null;
  onOpenMenu: () => void;
  onNewChat: () => void;
  onRetry: () => void;
  onSend: (text: string, mode?: PromptMode, attachments?: PromptAttachmentInput[]) => void;
  onAbort: () => void;
  onTriggerAgent?: () => void;
  onResolveApproval?: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
  onPreemptScreen?: () => Promise<void>;
  onResumeScreen?: (sessionId?: string) => Promise<void>;
  onOpenToast?: (sessionId: string) => void;
  onDismissToast?: () => void;
}

type RenderEntry =
  | { kind: 'message'; key: string; message: Message; groupedSteps?: ActivityStep[]; groupRunning?: boolean; streaming?: boolean }
  | { kind: 'activity_only'; key: string; steps: ActivityStep[]; isRunning: boolean; incompleteNotice?: boolean };

function buildRenderEntries(messages: Message[], isRunning: boolean, isAwaitingApproval: boolean): RenderEntry[] {
  const entries: RenderEntry[] = [];
  let pendingSteps: ActivityStep[] = [];
  let pendingKey = '';

  const flushStepsOnly = (incompleteNotice = false) => {
    if (!pendingSteps.length) return;
    entries.push({
      kind: 'activity_only',
      key: `act-${pendingKey}`,
      steps: pendingSteps,
      isRunning: isRunning && pendingSteps.some((s) => s.tool.status === 'running'),
      incompleteNotice,
    });
    pendingSteps = [];
    pendingKey = '';
  };

  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === 'user') {
      flushStepsOnly(false);
      entries.push({ kind: 'message', key: m.id, message: m });
      continue;
    }

    const hasTools = Boolean(m.toolCalls?.length);
    const hasContent = Boolean(m.content.trim());
    const isLast = i === messages.length - 1;

    if (hasTools) {
      if (!pendingKey) pendingKey = m.id;
      m.toolCalls!.forEach((tc, idx) => {
        pendingSteps.push({
          tool: tc,
          thought: idx === 0 && hasContent ? m.content.trim() : undefined,
        });
      });

      // If this tool message is the final message in the list, decide whether it's still running or stopped silently
      if (isLast) {
        const silentStop = !isRunning && !isAwaitingApproval;
        flushStepsOnly(silentStop);
      }
      continue;
    }

    if (hasContent) {
      const stepsForMsg = pendingSteps.length ? pendingSteps : undefined;
      const groupRun = Boolean(stepsForMsg && isRunning && stepsForMsg.some((s) => s.tool.status === 'running'));
      pendingSteps = [];
      pendingKey = '';
      entries.push({
        kind: 'message',
        key: m.id,
        message: m,
        groupedSteps: stepsForMsg,
        groupRunning: groupRun,
        streaming: isRunning && isLast && m.content.length > 0,
      });
    } else if (isLast && pendingSteps.length > 0) {
      flushStepsOnly(!isRunning && !isAwaitingApproval);
    }
  }

  return entries;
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
  screenLease,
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
  onPreemptScreen,
  onResumeScreen,
  onOpenToast,
  onDismissToast,
}: ChatScreenProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [leaseBusy, setLeaseBusy] = useState(false);
  const listRef = useRef<FlatList<RenderEntry>>(null);

  const isRole = Boolean(agent && !agent.isDefault);
  const isRunning = session?.status === 'running';
  const pendingApproval = session?.pendingApproval ?? null;
  const messages = session?.messages ?? [];
  const lastMsg = messages[messages.length - 1];

  const renderEntries = useMemo(
    () => buildRenderEntries(messages, Boolean(isRunning), Boolean(pendingApproval)),
    [messages, isRunning, pendingApproval],
  );

  useEffect(() => {
    if (renderEntries.length > 0) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
    }
  }, [renderEntries.length, lastMsg?.content, lastMsg?.toolCalls?.length, pendingApproval?.id]);

  const canSend = (Boolean(input.trim()) || attachments.length > 0) && !pendingApproval;

  const submit = (text: string) => {
    const cleanText = text.trim();
    if ((!cleanText && attachments.length === 0) || pendingApproval) return;
    const payloadAttachments: PromptAttachmentInput[] | undefined = attachments.length
      ? attachments.map(({ name, mimeType, base64, size }) => ({ name, mimeType, base64, size }))
      : undefined;
    onSend(cleanText, isRunning ? mode : undefined, payloadAttachments);
    setInput('');
    setAttachments([]);
    setAttachMenuOpen(false);
  };

  const pushAttachment = (item: PendingAttachment) => {
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        Alert.alert('附件已达上限', `单条消息最多发送 ${MAX_ATTACHMENTS} 个附件。`);
        return prev;
      }
      return [...prev, item];
    });
  };

  const handlePickImage = async (fromCamera: boolean) => {
    setAttachMenuOpen(false);
    try {
      if (fromCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相机权限', '请在系统设置中允许 Dabai 访问相机。');
          return;
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相册权限', '请在系统设置中允许 Dabai 访问相册。');
          return;
        }
      }

      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({
            mediaTypes: ['images'],
            quality: 0.72,
            base64: true,
          })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            quality: 0.72,
            base64: true,
            allowsMultipleSelection: true,
            selectionLimit: MAX_ATTACHMENTS - attachments.length,
          });

      if (res.canceled || !res.assets?.length) return;
      for (const asset of res.assets) {
        if (!asset.base64) continue;
        const mime = asset.mimeType || 'image/jpeg';
        const ext = mime.split('/')[1] || 'jpg';
        pushAttachment({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: asset.fileName || `photo-${Date.now()}.${ext}`,
          mimeType: mime,
          base64: asset.base64,
          size: asset.fileSize ?? Math.round((asset.base64.length * 3) / 4),
          previewUri: asset.uri,
          isImage: true,
        });
      }
    } catch (e) {
      Alert.alert('选图失败', e instanceof Error ? e.message : '无法读取图片');
    }
  };

  const handlePickDocument = async () => {
    setAttachMenuOpen(false);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: [
          'application/pdf',
          'text/*',
          'application/json',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'image/*',
        ],
      });
      if (res.canceled || !res.assets?.length) return;
      const file = res.assets[0];
      if (file.size && file.size > MAX_ATTACHMENT_BYTES) {
        Alert.alert('文件过大', '单个附件不能超过 8MB。');
        return;
      }
      const base64 = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const mime = file.mimeType || 'application/octet-stream';
      pushAttachment({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name || 'document',
        mimeType: mime,
        base64,
        size: file.size ?? Math.round((base64.length * 3) / 4),
        previewUri: mime.startsWith('image/') ? file.uri : undefined,
        isImage: mime.startsWith('image/'),
      });
    } catch (e) {
      Alert.alert('读取文件失败', e instanceof Error ? e.message : '无法读取所选文档');
    }
  };

  const scheduleLabel = agent?.schedule?.enabled
    ? agent.schedule.repeat === 'interval'
      ? `每 ${agent.schedule.intervalMinutes || 60} 分钟提醒`
      : `${agent.schedule.repeat === 'weekdays' ? '工作日' : '每天'} ${agent.schedule.time}`
    : '未开启定时提醒';

  const showThinking =
    isRunning &&
    (lastMsg?.role !== 'assistant' || (!lastMsg.content && !lastMsg.toolCalls?.length));

  const showScreenLeaseBanner = Boolean(screenLease?.active || screenLease?.pausedByHuman);

  const handleLeaseAction = async (kind: 'preempt' | 'resume') => {
    setLeaseBusy(true);
    try {
      if (kind === 'preempt') {
        await onPreemptScreen?.();
      } else {
        await onResumeScreen?.(session?.id);
      }
    } finally {
      setLeaseBusy(false);
    }
  };

  return (
    <View style={styles.root}>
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
        <Pressable onPress={() => onOpenToast?.(toast.sessionId)} style={styles.toastBanner}>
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

      {showScreenLeaseBanner && screenLease ? (
        <View style={[styles.leaseBanner, screenLease.pausedByHuman && styles.leaseBannerPaused]}>
          <View style={styles.leaseLeft}>
            <Hand size={14} color={screenLease.pausedByHuman ? colors.accentWarm : colors.info} />
            <Text numberOfLines={1} style={styles.leaseText}>
              {screenLease.pausedByHuman
                ? 'Mac 电脑操控已暂停，等待归还控制权'
                : `${screenLease.holderAgentName || '大白'} 正在操控 Mac 屏幕`}
            </Text>
          </View>
          {screenLease.pausedByHuman ? (
            <Pressable
              disabled={leaseBusy}
              onPress={() => void handleLeaseAction('resume')}
              style={styles.leaseActionBtn}
            >
              <Text style={styles.leaseActionText}>{leaseBusy ? '处理中' : '归还继续'}</Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={leaseBusy}
              onPress={() => void handleLeaseAction('preempt')}
              style={[styles.leaseActionBtn, styles.leasePreemptBtn]}
            >
              <Text style={styles.leaseActionText}>{leaseBusy ? '暂停中' : '接管暂停'}</Text>
            </Pressable>
          )}
        </View>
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
        keyboardVerticalOffset={Platform.OS === 'ios' ? 12 : 0}
      >
        {loading && !session ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.inkMuted} />
            <Text style={styles.loadingText}>正在连接 Dabai Brain...</Text>
          </View>
        ) : messages.length === 0 ? (
          <ScrollView contentContainerStyle={styles.emptyWrap}>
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
                <Text style={styles.subtitle}>支持发图、文档解析，与电脑、微信共享历史记录。</Text>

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
          </ScrollView>
        ) : (
          <FlatList
            ref={listRef}
            data={renderEntries}
            keyExtractor={(item) => item.key}
            contentContainerStyle={styles.listContent}
            keyboardDismissMode="interactive"
            renderItem={({ item }) => {
              if (item.kind === 'activity_only') {
                return (
                  <View style={styles.activityOnlyRow}>
                    <View style={styles.avatarSpacer}>
                      <AgentAvatar avatar={agent?.avatar ?? 'dabai'} size={28} rounded />
                    </View>
                    <View style={styles.activityOnlyBody}>
                      <ToolActivityGroup steps={item.steps} isRunning={item.isRunning} />
                      {item.incompleteNotice ? (
                        <View style={styles.incompleteCard}>
                          <Text style={styles.incompleteText}>
                            操作步骤已暂停或未生成最终回复，可点击继续完成。
                          </Text>
                          <Pressable
                            onPress={() => onSend('请基于刚才已经完成的步骤继续，并直接告诉我结果。')}
                            style={styles.continueBtn}
                          >
                            <RotateCcw size={12} color={colors.inkPrimary} />
                            <Text style={styles.continueBtnText}>继续执行</Text>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  </View>
                );
              }
              return (
                <MessageItem
                  message={item.message}
                  agent={agent}
                  streaming={item.streaming}
                  groupedSteps={item.groupedSteps}
                  groupRunning={item.groupRunning}
                />
              );
            }}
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
                    纠偏
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setMode('follow_up')}
                  style={[styles.modeBtn, mode === 'follow_up' && styles.modeBtnActive]}
                >
                  <Text style={[styles.modeText, mode === 'follow_up' && styles.modeTextActive]}>
                    排队
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {attachMenuOpen ? (
            <View style={styles.attachMenu}>
              <Pressable onPress={() => void handlePickImage(false)} style={styles.attachMenuBtn}>
                <ImageIcon size={15} color={colors.inkPrimary} />
                <Text style={styles.attachMenuText}>相册图片</Text>
              </Pressable>
              <Pressable onPress={() => void handlePickImage(true)} style={styles.attachMenuBtn}>
                <Camera size={15} color={colors.inkPrimary} />
                <Text style={styles.attachMenuText}>拍照</Text>
              </Pressable>
              <Pressable onPress={() => void handlePickDocument()} style={styles.attachMenuBtn}>
                <FileText size={15} color={colors.inkPrimary} />
                <Text style={styles.attachMenuText}>选择文档</Text>
              </Pressable>
            </View>
          ) : null}

          {attachments.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.pendingAttachRow}
            >
              {attachments.map((att) => (
                <View key={att.localId} style={styles.pendingAttachCard}>
                  {att.isImage && att.previewUri ? (
                    <Image source={{ uri: att.previewUri }} style={styles.pendingThumb} />
                  ) : (
                    <View style={styles.pendingDocPill}>
                      <FileText size={13} color={colors.inkSecondary} />
                      <Text numberOfLines={1} style={styles.pendingDocName}>
                        {att.name}
                      </Text>
                    </View>
                  )}
                  <Pressable
                    onPress={() => setAttachments((prev) => prev.filter((x) => x.localId !== att.localId))}
                    style={styles.removeAttachBtn}
                    hitSlop={6}
                  >
                    <X size={10} color={colors.white} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}

          <View style={styles.composer}>
            <Pressable
              disabled={Boolean(pendingApproval)}
              onPress={() => setAttachMenuOpen((v) => !v)}
              style={[styles.attachTrigger, attachMenuOpen && styles.attachTriggerActive]}
              hitSlop={6}
            >
              <Paperclip size={18} color={attachMenuOpen ? colors.inkPrimary : colors.inkMuted} />
            </Pressable>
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
                      : '给大白发消息，可添加图片或文档...'
              }
              placeholderTextColor={colors.inkFaint}
              style={styles.input}
            />
            {isRunning ? (
              <Pressable onPress={onAbort} style={styles.stopBtn}>
                <Square size={12} color={colors.inkPrimary} fill={colors.inkPrimary} />
              </Pressable>
            ) : null}
            <Pressable
              disabled={!canSend}
              onPress={() => submit(input)}
              style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
            >
              <ArrowUp size={17} color={canSend ? colors.white : colors.inkFaint} />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </View>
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
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(28, 25, 23, 0.05)',
  },
  topBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  topTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '600',
    color: colors.inkPrimary,
    marginHorizontal: 8,
  },
  leaseBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.infoSoft,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(37, 99, 235, 0.16)',
  },
  leaseBannerPaused: {
    backgroundColor: colors.accentWarmSoft,
    borderBottomColor: 'rgba(217, 119, 6, 0.2)',
  },
  leaseLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
  },
  leaseText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
    flex: 1,
  },
  leaseActionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  leasePreemptBtn: {
    backgroundColor: colors.danger,
  },
  leaseActionText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.white,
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
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  heroWrap: {
    padding: 4,
    borderRadius: 24,
    backgroundColor: colors.accentWarmSoft,
  },
  greeting: {
    marginTop: 14,
    fontSize: 20,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 13.5,
    color: colors.inkMuted,
    textAlign: 'center',
    lineHeight: 20,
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
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  promptTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  promptTitle: {
    fontSize: 14,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  promptDesc: {
    fontSize: 12.5,
    color: colors.inkMuted,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 20,
  },
  activityOnlyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 16,
  },
  avatarSpacer: {
    marginTop: 2,
  },
  activityOnlyBody: {
    flex: 1,
    gap: 6,
  },
  incompleteCard: {
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  incompleteText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.inkSecondary,
    lineHeight: 18,
  },
  continueBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  continueBtnText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    marginBottom: 12,
  },
  thinkingText: {
    fontSize: 13.5,
    color: colors.inkMuted,
  },
  toastBanner: {
    marginHorizontal: 12,
    marginTop: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    elevation: 2,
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
    fontSize: 12,
    color: colors.inkMuted,
  },
  roleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
    gap: 10,
  },
  roleBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  roleBannerMeta: {
    flex: 1,
    gap: 2,
  },
  roleBannerSub: {
    fontSize: 12.5,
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
    fontWeight: '500',
  },
  roleTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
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
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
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
    marginTop: 4,
    marginBottom: 14,
    padding: 13,
    borderRadius: 14,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    gap: 9,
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
    fontSize: 13.5,
    fontWeight: '600',
    color: '#92400e',
  },
  approvalHash: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: '#b45309',
  },
  approvalSummary: {
    fontSize: 13,
    color: colors.inkPrimary,
    lineHeight: 19,
  },
  approvalArgsBox: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: '#fef3c7',
    borderRadius: 10,
    padding: 9,
  },
  approvalArgsText: {
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: 'monospace',
    color: colors.inkSecondary,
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
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  approvalRejectText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  approvalApproveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#b45309',
  },
  approvalApproveText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.white,
  },
  btnDisabled: {
    opacity: 0.45,
  },
  footer: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 10,
    gap: 6,
  },
  queueWrap: {
    gap: 4,
  },
  queueItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  queueBadge: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.accentWarm,
    backgroundColor: colors.accentWarmSoft,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
  },
  queueBadgeFollow: {
    color: colors.inkSecondary,
    backgroundColor: colors.active,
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
    paddingHorizontal: 4,
  },
  runningHint: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  modeSwitch: {
    flexDirection: 'row',
    gap: 4,
  },
  modeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  modeBtnActive: {
    backgroundColor: colors.inkPrimary,
  },
  modeText: {
    fontSize: 11.5,
    color: colors.inkSecondary,
  },
  modeTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  attachMenu: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 2,
  },
  attachMenuBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  attachMenuText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  pendingAttachRow: {
    gap: 8,
    paddingHorizontal: 2,
    paddingTop: 2,
  },
  pendingAttachCard: {
    position: 'relative',
  },
  pendingThumb: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  pendingDocPill: {
    height: 40,
    maxWidth: 160,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  pendingDocName: {
    fontSize: 12,
    color: colors.inkSecondary,
    flexShrink: 1,
  },
  removeAttachBtn: {
    position: 'absolute',
    top: -5,
    right: -5,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.inkPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 24,
    paddingLeft: 8,
    paddingRight: 7,
    paddingVertical: 6,
    minHeight: 46,
  },
  attachTrigger: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachTriggerActive: {
    backgroundColor: colors.hover,
  },
  input: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    color: colors.inkPrimary,
    maxHeight: 110,
    paddingTop: Platform.OS === 'ios' ? 6 : 4,
    paddingBottom: Platform.OS === 'ios' ? 6 : 4,
    textAlignVertical: 'center',
  },
  stopBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.inkPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    backgroundColor: colors.hover,
  },
});
