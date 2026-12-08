import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Play,
  Plus,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react-native';
import type { TaskItem, TaskPriority, TaskStatus } from '@dabai/shared';
import {
  clearCompletedTasks,
  createTask,
  deleteTask,
  dispatchTask,
  stopTask,
  updateTask,
} from '../api/client';
import { colors } from '../theme';

interface TasksScreenProps {
  tasks: TaskItem[];
  onRefresh: () => Promise<void>;
  onOpenSession: (sessionId: string) => void;
}

type FilterKey = 'all' | 'active' | 'done';

const STATUS_META: Record<TaskStatus, { label: string; bg: string; fg: string; order: number }> = {
  needs_human: { label: '需你拍板', bg: colors.dangerSoft, fg: colors.danger, order: 0 },
  working: { label: '执行中', bg: colors.accentWarmSoft, fg: '#b45309', order: 1 },
  failed: { label: '执行异常', bg: colors.dangerSoft, fg: colors.danger, order: 2 },
  todo: { label: '待办', bg: colors.hover, fg: colors.inkSecondary, order: 3 },
  done: { label: '已完成', bg: colors.onlineSoft, fg: colors.online, order: 4 },
};

const PRIORITY_META: Record<TaskPriority, { label: string; color: string }> = {
  high: { label: '高优先', color: colors.danger },
  medium: { label: '普通', color: colors.accentWarm },
  low: { label: '低优先', color: colors.inkMuted },
};

function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

export function TasksScreen({ tasks, onRefresh, onOpenSession }: TasksScreenProps) {
  const [filter, setFilter] = useState<FilterKey>('active');
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [mandate, setMandate] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [saving, setSaving] = useState(false);

  const counts = useMemo(() => {
    let needsHuman = 0;
    let working = 0;
    let todo = 0;
    let done = 0;
    for (const t of tasks) {
      if (t.status === 'needs_human') needsHuman += 1;
      else if (t.status === 'working') working += 1;
      else if (t.status === 'done') done += 1;
      else todo += 1;
    }
    return { needsHuman, working, todo, done };
  }, [tasks]);

  const filtered = useMemo(() => {
    const list = tasks.filter((t) => {
      if (filter === 'active') return t.status !== 'done';
      if (filter === 'done') return t.status === 'done';
      return true;
    });
    return [...list].sort((a, b) => STATUS_META[a.status].order - STATUS_META[b.status].order);
  }, [tasks, filter]);

  const doRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCreate = async (dispatchNow: boolean) => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await createTask({
        title: title.trim(),
        mandate: mandate.trim() || undefined,
        priority,
        kind: dispatchNow ? 'agent' : 'manual',
        dispatchNow,
      });
      setTitle('');
      setMandate('');
      setPriority('medium');
      setModalOpen(false);
      await onRefresh();
    } catch (e) {
      Alert.alert('创建失败', e instanceof Error ? e.message : '无法创建任务');
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await fn();
      await onRefresh();
    } catch (e) {
      Alert.alert('操作失败', e instanceof Error ? e.message : '请求异常');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearCompleted = () => {
    if (counts.done === 0) return;
    Alert.alert('清理已完成任务', `确定删除全部 ${counts.done} 条已完成任务吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '清理',
        style: 'destructive',
        onPress: () => void runAction('clear-all', () => clearCompletedTasks()),
      },
    ]);
  };

  return (
    <View style={styles.root}>
      {/* Top Bar */}
      <View style={styles.topbar}>
        <Text style={styles.topTitle}>任务与待办</Text>
        <View style={styles.topActions}>
          {counts.done > 0 ? (
            <Pressable onPress={handleClearCompleted} style={styles.topGhostBtn}>
              <Text style={styles.topGhostText}>清已完成</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => setModalOpen(true)} style={styles.addBtn}>
            <Plus size={15} color={colors.white} />
            <Text style={styles.addBtnText}>新建</Text>
          </Pressable>
        </View>
      </View>

      {/* Summary Chips */}
      <View style={styles.statsRow}>
        <View style={[styles.statPill, counts.needsHuman > 0 && styles.statPillAlert]}>
          <Text style={[styles.statVal, counts.needsHuman > 0 && { color: colors.danger }]}>
            {counts.needsHuman}
          </Text>
          <Text style={styles.statLabel}>需拍板</Text>
        </View>
        <View style={styles.statPill}>
          <Text style={[styles.statVal, counts.working > 0 && { color: colors.accentWarm }]}>
            {counts.working}
          </Text>
          <Text style={styles.statLabel}>执行中</Text>
        </View>
        <View style={styles.statPill}>
          <Text style={styles.statVal}>{counts.todo}</Text>
          <Text style={styles.statLabel}>待处理</Text>
        </View>
        <View style={styles.statPill}>
          <Text style={[styles.statVal, { color: colors.online }]}>{counts.done}</Text>
          <Text style={styles.statLabel}>已完成</Text>
        </View>
      </View>

      {/* Filter Tabs */}
      <View style={styles.filterRow}>
        {(
          [
            { key: 'active', label: '进行与待办' },
            { key: 'all', label: `全部 (${tasks.length})` },
            { key: 'done', label: `已完成 (${counts.done})` },
          ] as const
        ).map((tab) => (
          <Pressable
            key={tab.key}
            onPress={() => setFilter(tab.key)}
            style={[styles.filterTab, filter === tab.key && styles.filterTabActive]}
          >
            <Text style={[styles.filterText, filter === tab.key && styles.filterTextActive]}>
              {tab.label}
            </Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void doRefresh()} />}
      >
        {filtered.length === 0 ? (
          <View style={styles.emptyBox}>
            <CheckCircle2 size={32} color={colors.inkFaint} />
            <Text style={styles.emptyTitle}>当前没有任务</Text>
            <Text style={styles.emptyDesc}>
              点右上角「新建」记录待办，或直接派发给后台大白异步执行。
            </Text>
          </View>
        ) : (
          filtered.map((task) => {
            const st = STATUS_META[task.status];
            const pri = PRIORITY_META[task.priority];
            const isBusy = busyId === task.id;
            const expanded = expandedId === task.id;
            const targetSessionId = task.workerSessionId || task.sourceSessionId;

            return (
              <View
                key={task.id}
                style={[
                  styles.card,
                  task.status === 'needs_human' && styles.cardAlert,
                  task.status === 'done' && styles.cardDone,
                ]}
              >
                <View style={styles.cardHeader}>
                  <Pressable
                    disabled={isBusy}
                    onPress={() =>
                      void runAction(task.id, () =>
                        updateTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' }),
                      )
                    }
                    style={[styles.checkCircle, task.status === 'done' && styles.checkCircleDone]}
                  >
                    {task.status === 'done' ? <Check size={12} color={colors.white} /> : null}
                  </Pressable>
                  <View style={styles.cardTitleWrap}>
                    <Text
                      style={[styles.cardTitle, task.status === 'done' && styles.cardTitleDone]}
                    >
                      {task.title}
                    </Text>
                    <View style={styles.badgeRow}>
                      <View style={[styles.statusBadge, { backgroundColor: st.bg }]}>
                        <Text style={[styles.statusBadgeText, { color: st.fg }]}>{st.label}</Text>
                      </View>
                      <Text style={[styles.priorityText, { color: pri.color }]}>{pri.label}</Text>
                      <Text style={styles.timeText}>{formatShortTime(task.updatedAt)}</Text>
                    </View>
                  </View>
                </View>

                {task.mandate ? (
                  <Text style={styles.mandateText} numberOfLines={expanded ? undefined : 2}>
                    {task.mandate}
                  </Text>
                ) : null}

                {task.attentionReason ? (
                  <View style={styles.attentionBox}>
                    <AlertCircle size={13} color={colors.danger} />
                    <Text style={styles.attentionText}>{task.attentionReason}</Text>
                  </View>
                ) : null}

                {task.resultSummary ? (
                  <View style={styles.summaryBox}>
                    <Text style={styles.summaryLabel}>交付摘要</Text>
                    <Text style={styles.summaryText} numberOfLines={expanded ? undefined : 3}>
                      {task.resultSummary}
                    </Text>
                  </View>
                ) : null}

                {task.timeline?.length > 0 ? (
                  <Pressable
                    onPress={() => setExpandedId((cur) => (cur === task.id ? null : task.id))}
                    style={styles.timelineToggle}
                  >
                    {expanded ? (
                      <ChevronDown size={13} color={colors.inkMuted} />
                    ) : (
                      <ChevronRight size={13} color={colors.inkMuted} />
                    )}
                    <Clock size={12} color={colors.inkMuted} />
                    <Text style={styles.timelineToggleText}>
                      执行时间线（{task.timeline.length}）
                    </Text>
                  </Pressable>
                ) : null}

                {expanded && task.timeline?.length > 0 ? (
                  <View style={styles.timelineBox}>
                    {task.timeline.map((entry, idx) => (
                      <View key={`${task.id}-tl-${idx}`} style={styles.timelineRow}>
                        <Text style={styles.timelineAt}>{formatShortTime(entry.at)}</Text>
                        <Text style={styles.timelineSummary}>{entry.summary}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                <View style={styles.cardActions}>
                  {targetSessionId ? (
                    <Pressable
                      onPress={() => onOpenSession(targetSessionId)}
                      style={styles.actionPill}
                    >
                      <ExternalLink size={12} color={colors.inkPrimary} />
                      <Text style={styles.actionPillText}>
                        {task.status === 'needs_human' ? '去拍板' : '查看现场'}
                      </Text>
                    </Pressable>
                  ) : null}

                  {task.status === 'working' ? (
                    <Pressable
                      disabled={isBusy}
                      onPress={() => void runAction(task.id, () => stopTask(task.id))}
                      style={styles.actionPill}
                    >
                      <Square size={11} color={colors.danger} fill={colors.danger} />
                      <Text style={[styles.actionPillText, { color: colors.danger }]}>停止</Text>
                    </Pressable>
                  ) : task.status === 'todo' || task.status === 'failed' ? (
                    <Pressable
                      disabled={isBusy}
                      onPress={() => void runAction(task.id, () => dispatchTask(task.id))}
                      style={[styles.actionPill, styles.actionPillPrimary]}
                    >
                      {isBusy ? (
                        <ActivityIndicator size="small" color={colors.white} style={{ transform: [{ scale: 0.65 }] }} />
                      ) : (
                        <Play size={11} color={colors.white} />
                      )}
                      <Text style={styles.actionPillPrimaryText}>
                        {task.status === 'failed' ? '重试派发' : '派发大白'}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    disabled={isBusy}
                    onPress={() =>
                      Alert.alert('删除任务', `确定删除「${task.title}」吗？`, [
                        { text: '取消', style: 'cancel' },
                        {
                          text: '删除',
                          style: 'destructive',
                          onPress: () => void runAction(task.id, () => deleteTask(task.id)),
                        },
                      ])
                    }
                    style={styles.deleteIconBtn}
                    hitSlop={8}
                  >
                    <Trash2 size={14} color={colors.inkMuted} />
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* New Task Modal */}
      <Modal visible={modalOpen} transparent animationType="slide" onRequestClose={() => setModalOpen(false)}>
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <SafeAreaView style={styles.modalSheet} edges={['bottom']}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle}>新建任务 / 后台派发</Text>
              <Pressable onPress={() => setModalOpen(false)} hitSlop={8}>
                <X size={20} color={colors.inkSecondary} />
              </Pressable>
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={styles.formField}>
                <Text style={styles.fieldLabel}>任务标题</Text>
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  placeholder="例如：汇总本周 Git 提交并整理周报"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.formField}>
                <Text style={styles.fieldLabel}>执行要求与边界（可选）</Text>
                <TextInput
                  value={mandate}
                  onChangeText={setMandate}
                  placeholder="说明背景、交付形式或注意事项..."
                  placeholderTextColor={colors.inkFaint}
                  multiline
                  style={[styles.input, styles.textArea]}
                />
              </View>

              <View style={styles.formField}>
                <Text style={styles.fieldLabel}>优先级</Text>
                <View style={styles.priorityRow}>
                  {(['high', 'medium', 'low'] as const).map((p) => (
                    <Pressable
                      key={p}
                      onPress={() => setPriority(p)}
                      style={[styles.priChip, priority === p && styles.priChipActive]}
                    >
                      <Text style={[styles.priChipText, priority === p && styles.priChipTextActive]}>
                        {PRIORITY_META[p].label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalActions}>
              <Pressable
                disabled={!title.trim() || saving}
                onPress={() => void handleCreate(false)}
                style={[styles.secondaryCta, (!title.trim() || saving) && styles.disabled]}
              >
                <Text style={styles.secondaryCtaText}>仅记为待办</Text>
              </Pressable>
              <Pressable
                disabled={!title.trim() || saving}
                onPress={() => void handleCreate(true)}
                style={[styles.primaryCta, (!title.trim() || saving) && styles.disabled]}
              >
                <Send size={13} color={colors.white} />
                <Text style={styles.primaryCtaText}>
                  {saving ? '派发中...' : '立即派发给大白'}
                </Text>
              </Pressable>
            </View>
          </SafeAreaView>
        </KeyboardAvoidingView>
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
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  topGhostBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  topGhostText: {
    fontSize: 12,
    color: colors.inkSecondary,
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
  statsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 12,
  },
  statPill: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 12,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 2,
  },
  statPillAlert: {
    borderColor: '#fecaca',
    backgroundColor: colors.dangerBg,
  },
  statVal: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.inkPrimary,
  },
  statLabel: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  filterTab: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  filterTabActive: {
    backgroundColor: colors.inkPrimary,
  },
  filterText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  filterTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingBottom: 24,
    gap: 10,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    gap: 8,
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
    paddingHorizontal: 24,
    lineHeight: 19,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 14,
    padding: 13,
    gap: 9,
  },
  cardAlert: {
    borderColor: '#fca5a5',
    backgroundColor: '#fffafa',
  },
  cardDone: {
    opacity: 0.78,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: colors.borderDefault,
    marginTop: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkCircleDone: {
    backgroundColor: colors.online,
    borderColor: colors.online,
  },
  cardTitleWrap: {
    flex: 1,
    gap: 5,
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.inkPrimary,
    lineHeight: 20,
  },
  cardTitleDone: {
    textDecorationLine: 'line-through',
    color: colors.inkMuted,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  priorityText: {
    fontSize: 11,
    fontWeight: '500',
  },
  timeText: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  mandateText: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.inkSecondary,
  },
  attentionBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: colors.dangerBg,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  attentionText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.danger,
  },
  summaryBox: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
  },
  summaryLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.inkMuted,
  },
  summaryText: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkPrimary,
  },
  timelineToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  timelineToggleText: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  timelineBox: {
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle,
    paddingLeft: 10,
    gap: 5,
  },
  timelineRow: {
    gap: 1,
  },
  timelineAt: {
    fontSize: 10.5,
    color: colors.inkMuted,
  },
  timelineSummary: {
    fontSize: 12,
    color: colors.inkSecondary,
    lineHeight: 17,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    paddingTop: 2,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  actionPillText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  actionPillPrimary: {
    backgroundColor: colors.inkPrimary,
  },
  actionPillPrimaryText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.white,
  },
  deleteIconBtn: {
    padding: 6,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(28, 25, 23, 0.36)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 16,
    gap: 12,
  },
  modalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  formField: {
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
    minHeight: 74,
    textAlignVertical: 'top',
  },
  priorityRow: {
    flexDirection: 'row',
    gap: 8,
  },
  priChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
  },
  priChipActive: {
    backgroundColor: colors.inkPrimary,
    borderColor: colors.inkPrimary,
  },
  priChipText: {
    fontSize: 13,
    color: colors.inkSecondary,
  },
  priChipTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  secondaryCta: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    alignItems: 'center',
  },
  secondaryCtaText: {
    fontSize: 13.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  primaryCta: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.inkPrimary,
  },
  primaryCtaText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.white,
  },
  disabled: {
    opacity: 0.45,
  },
});
