import { useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Bell,
  Clock,
  Edit3,
  MessageSquare,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react-native';
import {
  AGENT_AVATAR_PRESETS,
  DABAI_BUILTIN_AVATARS,
  DEFAULT_AGENT_AVATAR,
  VALID_NOTIFICATION_CHANNELS,
  type AgentProfile,
  type NotificationChannelId,
  type ScheduleRepeat,
  type UpsertAgentRequest,
} from '@dabai/shared';
import { createAgent, deleteAgent, triggerAgent, updateAgent } from '../api/client';
import { AgentAvatar } from '../components/AgentAvatar';
import { colors } from '../theme';

interface AgentsScreenProps {
  agents: AgentProfile[];
  onRefresh: () => Promise<void>;
  onOpenSession: (sessionId: string) => void;
}

const CHANNEL_NAME: Record<NotificationChannelId, string> = {
  wechat: '微信',
  feishu: '飞书',
  telegram: 'Telegram',
  ntfy: 'ntfy',
  webhook: 'Webhook',
};

function formatSchedule(agent: AgentProfile): string {
  const s = agent.schedule;
  if (!s?.enabled) return '未开启定时';
  if (s.repeat === 'interval') return `每 ${s.intervalMinutes || 60} 分钟`;
  return `${s.repeat === 'weekdays' ? '工作日' : '每天'} ${s.time}`;
}

interface DraftAgent {
  id?: string;
  name: string;
  tagline: string;
  avatar: string;
  systemPrompt: string;
  notifyChannels: NotificationChannelId[];
  scheduleEnabled: boolean;
  repeat: ScheduleRepeat;
  time: string;
  intervalMinutes: string;
  triggerPrompt: string;
}

const EMPTY_DRAFT: DraftAgent = {
  name: '',
  tagline: '',
  avatar: DEFAULT_AGENT_AVATAR,
  systemPrompt: '你是一个专注、简洁的个人专项助手，按要求用中文给出清晰结论。',
  notifyChannels: [],
  scheduleEnabled: false,
  repeat: 'daily',
  time: '09:00',
  intervalMinutes: '60',
  triggerPrompt: '请按你的职责整理并汇报最新进展。',
};

export function AgentsScreen({ agents, onRefresh, onOpenSession }: AgentsScreenProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<DraftAgent>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);

  const customAgents = agents.filter((a) => !a.isDefault);

  const doRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const openCreate = () => {
    setDraft(EMPTY_DRAFT);
    setModalOpen(true);
  };

  const openEdit = (agent: AgentProfile) => {
    setDraft({
      id: agent.id,
      name: agent.name,
      tagline: agent.tagline || '',
      avatar: agent.avatar || DEFAULT_AGENT_AVATAR,
      systemPrompt: agent.systemPrompt,
      notifyChannels: [...(agent.notifyChannels ?? [])],
      scheduleEnabled: Boolean(agent.schedule?.enabled),
      repeat: agent.schedule?.repeat ?? 'daily',
      time: agent.schedule?.time || '09:00',
      intervalMinutes: String(agent.schedule?.intervalMinutes ?? 60),
      triggerPrompt: agent.schedule?.prompt || '请按你的职责整理并汇报最新进展。',
    });
    setModalOpen(true);
  };

  const toggleChannel = (ch: NotificationChannelId) => {
    setDraft((prev) => ({
      ...prev,
      notifyChannels: prev.notifyChannels.includes(ch)
        ? prev.notifyChannels.filter((c) => c !== ch)
        : [...prev.notifyChannels, ch],
    }));
  };

  const handleSave = async () => {
    if (!draft.name.trim() || !draft.systemPrompt.trim() || saving) return;
    setSaving(true);
    try {
      const payload: UpsertAgentRequest = {
        name: draft.name.trim(),
        tagline: draft.tagline.trim() || undefined,
        avatar: draft.avatar,
        systemPrompt: draft.systemPrompt.trim(),
        notifyChannels: draft.notifyChannels,
        schedule: draft.scheduleEnabled
          ? {
              enabled: true,
              repeat: draft.repeat,
              time: draft.time.trim() || '09:00',
              intervalMinutes:
                draft.repeat === 'interval' ? Math.max(1, Number(draft.intervalMinutes) || 60) : undefined,
              prompt: draft.triggerPrompt.trim() || '请按你的职责整理并汇报最新进展。',
            }
          : null,
      };
      if (draft.id) {
        await updateAgent(draft.id, payload);
      } else {
        await createAgent(payload);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '无法保存助手');
    } finally {
      setSaving(false);
    }
  };

  const handleTrigger = async (agent: AgentProfile) => {
    setRunningId(agent.id);
    try {
      await triggerAgent(agent.id);
      if (agent.sessionId) onOpenSession(agent.sessionId);
    } catch (e) {
      Alert.alert('试跑失败', e instanceof Error ? e.message : '触发失败');
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = (agent: AgentProfile) => {
    Alert.alert('删除专项助手', `确定删除「${agent.name}」吗？它的专属对话也会一并移除。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteAgent(agent.id);
            await onRefresh();
          } catch (e) {
            Alert.alert('删除失败', e instanceof Error ? e.message : '操作失败');
          }
        },
      },
    ]);
  };

  return (
    <View style={styles.root}>
      <View style={styles.topbar}>
        <Text style={styles.topTitle}>专项助手</Text>
        <Pressable onPress={openCreate} style={styles.addBtn}>
          <Plus size={15} color={colors.white} />
          <Text style={styles.addBtnText}>新建助手</Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void doRefresh()} />}
      >
        <Text style={styles.sectionHint}>
          每个专项助手拥有独立上下文、私有记忆与定时推送，可推送到个人微信、飞书、ntfy 等通道。
        </Text>

        {customAgents.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>还没有专项助手</Text>
            <Text style={styles.emptyDesc}>
              点右上角「新建助手」，定制早间简报、热点追踪或定时提醒助手。
            </Text>
          </View>
        ) : (
          customAgents.map((agent) => (
            <View key={agent.id} style={styles.card}>
              <View style={styles.cardHead}>
                <AgentAvatar avatar={agent.avatar} size={42} />
                <View style={styles.cardMeta}>
                  <View style={styles.nameRow}>
                    <Text numberOfLines={1} style={styles.cardName}>
                      {agent.name}
                    </Text>
                    {agent.unreadCount > 0 ? (
                      <View style={styles.unreadBadge}>
                        <Text style={styles.unreadText}>{agent.unreadCount}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={styles.cardTagline}>
                    {agent.tagline || '专职定制助手'}
                  </Text>
                </View>
              </View>

              <View style={styles.metaChips}>
                <View style={styles.chip}>
                  <Clock size={11} color={agent.schedule?.enabled ? colors.accentWarm : colors.inkMuted} />
                  <Text
                    style={[
                      styles.chipText,
                      agent.schedule?.enabled && { color: '#b45309', fontWeight: '500' },
                    ]}
                  >
                    {formatSchedule(agent)}
                  </Text>
                </View>
                {agent.notifyChannels?.length ? (
                  <View style={styles.chip}>
                    <Bell size={11} color={colors.wechat} />
                    <Text style={styles.chipText}>
                      {agent.notifyChannels.map((c) => CHANNEL_NAME[c] || c).join(' / ')}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View style={styles.cardActions}>
                {agent.sessionId ? (
                  <Pressable
                    onPress={() => onOpenSession(agent.sessionId!)}
                    style={styles.actionPill}
                  >
                    <MessageSquare size={12} color={colors.inkPrimary} />
                    <Text style={styles.actionText}>对话</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  disabled={runningId === agent.id}
                  onPress={() => void handleTrigger(agent)}
                  style={[styles.actionPill, styles.actionPrimary]}
                >
                  <Play size={11} color={colors.white} />
                  <Text style={styles.actionPrimaryText}>
                    {runningId === agent.id ? '启动中' : '试跑'}
                  </Text>
                </Pressable>
                <Pressable onPress={() => openEdit(agent)} style={styles.iconBtn} hitSlop={8}>
                  <Edit3 size={15} color={colors.inkSecondary} />
                </Pressable>
                <Pressable onPress={() => handleDelete(agent)} style={styles.iconBtn} hitSlop={8}>
                  <Trash2 size={15} color={colors.inkMuted} />
                </Pressable>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Create / Edit Agent Modal */}
      <Modal visible={modalOpen} transparent animationType="slide" onRequestClose={() => setModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <SafeAreaView style={styles.modalSheet} edges={['top', 'bottom']}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle}>{draft.id ? '编辑专项助手' : '新建专项助手'}</Text>
              <Pressable onPress={() => setModalOpen(false)} hitSlop={8}>
                <X size={20} color={colors.inkSecondary} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.formScroll}>
              <Text style={styles.fieldLabel}>头像风格</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.avatarRow}>
                {DABAI_BUILTIN_AVATARS.map((item) => {
                  const selected = draft.avatar === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => setDraft((p) => ({ ...p, avatar: item.id }))}
                      style={[styles.avatarChoice, selected && styles.avatarChoiceActive]}
                    >
                      <AgentAvatar avatar={item.id} size={36} />
                    </Pressable>
                  );
                })}
                {AGENT_AVATAR_PRESETS.map((preset) => {
                  const selected = draft.avatar === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => setDraft((p) => ({ ...p, avatar: preset.id }))}
                      style={[styles.avatarChoice, selected && styles.avatarChoiceActive]}
                    >
                      <AgentAvatar avatar={preset.id} size={36} />
                    </Pressable>
                  );
                })}
              </ScrollView>

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>助手名称</Text>
                <TextInput
                  value={draft.name}
                  onChangeText={(v) => setDraft((p) => ({ ...p, name: v }))}
                  placeholder="例如：早间简报助手"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>一句话简介</Text>
                <TextInput
                  value={draft.tagline}
                  onChangeText={(v) => setDraft((p) => ({ ...p, tagline: v }))}
                  placeholder="例如：每天 9 点汇总待办与重点资讯"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>角色提示词（职责说明）</Text>
                <TextInput
                  value={draft.systemPrompt}
                  onChangeText={(v) => setDraft((p) => ({ ...p, systemPrompt: v }))}
                  multiline
                  style={[styles.input, styles.textArea]}
                />
              </View>

              <View style={styles.switchRow}>
                <View style={styles.switchLeft}>
                  <Text style={styles.fieldLabel}>开启定时触发</Text>
                  <Text style={styles.switchSub}>按北京时间自动运行并推送结果</Text>
                </View>
                <Switch
                  value={draft.scheduleEnabled}
                  onValueChange={(v) => setDraft((p) => ({ ...p, scheduleEnabled: v }))}
                  trackColor={{ true: colors.inkPrimary, false: colors.borderDefault }}
                />
              </View>

              {draft.scheduleEnabled ? (
                <View style={styles.schedBox}>
                  <View style={styles.repeatRow}>
                    {(
                      [
                        { id: 'daily', label: '每天' },
                        { id: 'weekdays', label: '工作日' },
                        { id: 'interval', label: '按间隔' },
                      ] as const
                    ).map((opt) => (
                      <Pressable
                        key={opt.id}
                        onPress={() => setDraft((p) => ({ ...p, repeat: opt.id }))}
                        style={[styles.repeatBtn, draft.repeat === opt.id && styles.repeatBtnActive]}
                      >
                        <Text
                          style={[
                            styles.repeatText,
                            draft.repeat === opt.id && styles.repeatTextActive,
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  {draft.repeat === 'interval' ? (
                    <View style={styles.field}>
                      <Text style={styles.fieldLabel}>间隔分钟数</Text>
                      <TextInput
                        value={draft.intervalMinutes}
                        onChangeText={(v) => setDraft((p) => ({ ...p, intervalMinutes: v }))}
                        keyboardType="number-pad"
                        placeholder="60"
                        style={styles.input}
                      />
                    </View>
                  ) : (
                    <View style={styles.field}>
                      <Text style={styles.fieldLabel}>触发时间（HH:mm）</Text>
                      <TextInput
                        value={draft.time}
                        onChangeText={(v) => setDraft((p) => ({ ...p, time: v }))}
                        placeholder="09:00"
                        style={styles.input}
                      />
                    </View>
                  )}

                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>定时触发口令</Text>
                    <TextInput
                      value={draft.triggerPrompt}
                      onChangeText={(v) => setDraft((p) => ({ ...p, triggerPrompt: v }))}
                      multiline
                      style={[styles.input, { minHeight: 56 }]}
                    />
                  </View>
                </View>
              ) : null}

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>外部手机通知通道</Text>
                <View style={styles.channelRow}>
                  {VALID_NOTIFICATION_CHANNELS.map((ch) => {
                    const active = draft.notifyChannels.includes(ch);
                    return (
                      <Pressable
                        key={ch}
                        onPress={() => toggleChannel(ch)}
                        style={[styles.channelPill, active && styles.channelPillActive]}
                      >
                        <Text style={[styles.channelText, active && styles.channelTextActive]}>
                          {CHANNEL_NAME[ch]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable onPress={() => setModalOpen(false)} style={styles.cancelBtn}>
                <Text style={styles.cancelText}>取消</Text>
              </Pressable>
              <Pressable
                disabled={!draft.name.trim() || !draft.systemPrompt.trim() || saving}
                onPress={() => void handleSave()}
                style={[
                  styles.saveBtn,
                  (!draft.name.trim() || !draft.systemPrompt.trim() || saving) && styles.disabled,
                ]}
              >
                <Text style={styles.saveText}>{saving ? '保存中...' : '保存助手'}</Text>
              </Pressable>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  topbar: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(28, 25, 23, 0.05)',
  },
  topTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  addBtnText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.white,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 24,
  },
  sectionHint: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkMuted,
    marginBottom: 2,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 48,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  emptyDesc: {
    fontSize: 13,
    color: colors.inkMuted,
    textAlign: 'center',
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 14,
    padding: 13,
    gap: 10,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  cardMeta: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardName: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.inkPrimary,
    flexShrink: 1,
  },
  unreadBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.white,
  },
  cardTagline: {
    fontSize: 12.5,
    color: colors.inkMuted,
  },
  metaChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: colors.surfaceMuted,
  },
  chipText: {
    fontSize: 11.5,
    color: colors.inkSecondary,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  actionText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  actionPrimary: {
    backgroundColor: colors.inkPrimary,
  },
  actionPrimaryText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.white,
  },
  iconBtn: {
    padding: 6,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(28, 25, 23, 0.36)',
  },
  modalSheet: {
    flex: 1,
    marginTop: 42,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  modalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  formScroll: {
    padding: 16,
    gap: 12,
    paddingBottom: 28,
  },
  avatarRow: {
    gap: 10,
    paddingVertical: 4,
  },
  avatarChoice: {
    padding: 3,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  avatarChoiceActive: {
    borderColor: colors.inkPrimary,
  },
  field: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: colors.inkPrimary,
  },
  textArea: {
    minHeight: 88,
    textAlignVertical: 'top',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  switchLeft: {
    gap: 2,
  },
  switchSub: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  schedBox: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  repeatRow: {
    flexDirection: 'row',
    gap: 8,
  },
  repeatBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
  },
  repeatBtnActive: {
    backgroundColor: colors.inkPrimary,
    borderColor: colors.inkPrimary,
  },
  repeatText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  repeatTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  channelRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  channelPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  channelPillActive: {
    backgroundColor: colors.inkPrimary,
    borderColor: colors.inkPrimary,
  },
  channelText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  channelTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 14,
    color: colors.inkSecondary,
  },
  saveBtn: {
    flex: 1.5,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.inkPrimary,
    alignItems: 'center',
  },
  saveText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.white,
  },
  disabled: {
    opacity: 0.45,
  },
});
