import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowUp, Menu, Sparkles, Square, SquarePen } from 'lucide-react-native';
import type { PromptMode, SessionDetail } from '@dabai/shared';
import { MessageItem } from '../components/MessageItem';
import { colors } from '../theme';

const avatarSource = require('../../assets/avatar.jpg');

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在 E2B 云沙箱执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前环境' },
  { title: '查询长期记忆', desc: '体验 OpenViking 分层记忆', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '只读扫描当前项目目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

interface ChatScreenProps {
  session: SessionDetail | null;
  loading: boolean;
  errorBanner: string | null;
  onOpenMenu: () => void;
  onNewChat: () => void;
  onRetry: () => void;
  onSend: (text: string, mode?: PromptMode) => void;
  onAbort: () => void;
}

export function ChatScreen({
  session,
  loading,
  errorBanner,
  onOpenMenu,
  onNewChat,
  onRetry,
  onSend,
  onAbort,
}: ChatScreenProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const listRef = useRef<FlatList>(null);

  const isRunning = session?.status === 'running';
  const messages = session?.messages ?? [];
  const lastMsg = messages[messages.length - 1];

  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
    }
  }, [messages.length, lastMsg?.content, lastMsg?.toolCalls?.length]);

  const submit = (text: string) => {
    if (!text.trim()) return;
    onSend(text.trim(), isRunning ? mode : undefined);
    setInput('');
  };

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
          {!session || messages.length === 0 ? '新对话' : session.title}
        </Text>
        <Pressable onPress={onNewChat} style={styles.topBtn} hitSlop={8}>
          <SquarePen size={18} color={colors.inkSecondary} />
        </Pressable>
      </View>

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
            <View style={styles.heroWrap}>
              <Image source={avatarSource} style={styles.heroAvatar} />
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
                streaming={
                  item.role === 'assistant' &&
                  Boolean(isRunning) &&
                  index === messages.length - 1 &&
                  item.content.length > 0
                }
              />
            )}
            ListFooterComponent={
              showThinking ? (
                <View style={styles.thinkingRow}>
                  <Image source={avatarSource} style={styles.thinkingAvatar} />
                  <ActivityIndicator size="small" color={colors.inkMuted} />
                  <Text style={styles.thinkingText}>正在思考...</Text>
                </View>
              ) : null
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
              value={input}
              onChangeText={setInput}
              multiline
              placeholder={
                isRunning
                  ? mode === 'steer'
                    ? '输入纠偏指令，本步后立刻生效...'
                    : '输入排队任务，本轮完成后执行...'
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
              disabled={!input.trim()}
              onPress={() => submit(input)}
              style={[styles.sendBtn, !input.trim() && styles.sendBtnDisabled]}
            >
              <ArrowUp size={17} color={input.trim() ? colors.white : colors.inkFaint} />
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
});
