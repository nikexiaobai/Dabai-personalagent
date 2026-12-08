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
  Clock,
  FileText,
  Hand,
  Image as ImageIcon,
  Menu,
  Paperclip,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  SquarePen,
  X,
} from 'lucide-react-native';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_RAW_BYTES,
  formatAgentSchedule,
  type AgentProfile,
  type PromptAttachmentInput,
  type PromptMode,
  type ScreenLeaseState,
  type SessionDetail,
} from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { MessageItem } from '../components/MessageItem';
import { ToolActivityGroup } from '../components/ToolActivityGroup';
import { colors } from '../theme';

import { ApprovalCard } from './chat/ApprovalCard';
import { buildRenderEntries, type RenderEntry } from './chat/buildRenderEntries';
import { styles } from './chat/styles';

const MAX_ATTACHMENTS = MAX_ATTACHMENTS_PER_MESSAGE;
const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_RAW_BYTES;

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
  const nearBottomRef = useRef(true);
  const prevEntryCountRef = useRef(0);

  const isRole = Boolean(agent && !agent.isDefault);
  const dabaiName = agent?.name?.trim() || '大白';
  const dabaiAvatar = agent?.avatar || 'dabai';
  const isRunning = session?.status === 'running';
  const pendingApproval = session?.pendingApproval ?? null;
  const messages = session?.messages ?? [];
  const lastMsg = messages[messages.length - 1];

  const renderEntries = useMemo(
    () => buildRenderEntries(messages, Boolean(isRunning), Boolean(pendingApproval)),
    [messages, isRunning, pendingApproval],
  );

  useEffect(() => {
    const added = renderEntries.length > prevEntryCountRef.current;
    prevEntryCountRef.current = renderEntries.length;
    if (renderEntries.length === 0 || (!nearBottomRef.current && !added)) return;
    const timer = setTimeout(() => {
      listRef.current?.scrollToEnd({ animated: added && !isRunning });
    }, 50);
    return () => clearTimeout(timer);
  }, [renderEntries.length, lastMsg?.content, lastMsg?.toolCalls?.length, pendingApproval?.id, isRunning]);

  const canSend = (Boolean(input.trim()) || attachments.length > 0) && !pendingApproval;

  const submit = (text: string) => {
    const cleanText = text.trim();
    if ((!cleanText && attachments.length === 0) || pendingApproval) return;
    nearBottomRef.current = true;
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
        const computedSize = asset.fileSize ?? Math.round((asset.base64.length * 3) / 4);
        if (computedSize > MAX_ATTACHMENT_BYTES) {
          Alert.alert('图片过大', `「${asset.fileName || '所选图片'}」超过 8MB 上限，请选择较小的图片。`);
          continue;
        }
        const mime = asset.mimeType || 'image/jpeg';
        const ext = mime.split('/')[1] || 'jpg';
        pushAttachment({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: asset.fileName || `photo-${Date.now()}.${ext}`,
          mimeType: mime,
          base64: asset.base64,
          size: computedSize,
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
      const computedSize = file.size ?? Math.round((base64.length * 3) / 4);
      if (computedSize > MAX_ATTACHMENT_BYTES) {
        Alert.alert('文件过大', '单个附件不能超过 8MB。');
        return;
      }
      const mime = file.mimeType || 'application/octet-stream';
      pushAttachment({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name || 'document',
        mimeType: mime,
        base64,
        size: computedSize,
        previewUri: mime.startsWith('image/') ? file.uri : undefined,
        isImage: mime.startsWith('image/'),
      });
    } catch (e) {
      Alert.alert('读取文件失败', e instanceof Error ? e.message : '无法读取所选文档');
    }
  };

  const scheduleBase = formatAgentSchedule(agent?.schedule);
  const scheduleLabel = scheduleBase
    ? agent?.schedule?.repeat === 'interval'
      ? `${scheduleBase}提醒`
      : scheduleBase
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
        await onResumeScreen?.(screenLease?.holderSessionId ?? undefined);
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
                  <AgentAvatar avatar={dabaiAvatar} size={68} />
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
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              nearBottomRef.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 96;
            }}
            scrollEventThrottle={64}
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
                      : `给${dabaiName}发消息，可添加图片或文档...`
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
