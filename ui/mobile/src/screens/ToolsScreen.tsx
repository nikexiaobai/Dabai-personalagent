import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Cpu,
  RefreshCw,
  Send,
  SlidersHorizontal,
} from 'lucide-react-native';
import type {
  NotificationChannelId,
  RiskTier,
  SystemHealth,
  SystemToolInfo,
  WechatBotStatus,
} from '@dabai/shared';
import { getSystemHealth, reloadMcpServers, testChannel } from '../api/client';
import { WechatConnectCard } from '../components/WechatConnectCard';
import { colors } from '../theme';
import {
  getToolDisplayName,
  resolveToolGroupLabel,
  RISK_META,
  RISK_ORDER,
} from '../utils/toolLabels';

interface ToolsScreenProps {
  wechatStatus: WechatBotStatus | null;
  onWechatStatusChange: (next: WechatBotStatus) => void;
  onOpenModelSettings: () => void;
  onOpenSession: (sessionId: string) => void;
}

type GroupByMode = 'function' | 'security';
type RiskFilter = 'all' | RiskTier;

const SANDBOX_LABEL: Record<SystemHealth['sandbox'], string> = {
  e2b: 'E2B 云沙箱',
  docker: 'Docker 沙箱',
  off: '已关闭',
};

export function ToolsScreen({
  wechatStatus,
  onWechatStatusChange,
  onOpenModelSettings,
  onOpenSession,
}: ToolsScreenProps) {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadingMcp, setReloadingMcp] = useState(false);
  const [testingChannel, setTestingChannel] = useState<NotificationChannelId | null>(null);

  const [groupBy, setGroupBy] = useState<GroupByMode>('function');
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const fetchHealth = useCallback(async () => {
    try {
      const h = await getSystemHealth();
      setHealth(h);
      if (h.wechat) onWechatStatusChange(h.wechat);
    } catch {
      // keep existing state
    } finally {
      setLoading(false);
    }
  }, [onWechatStatusChange]);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const doRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchHealth();
    } finally {
      setRefreshing(false);
    }
  };

  const handleReloadMcp = async () => {
    setReloadingMcp(true);
    try {
      const res = await reloadMcpServers();
      Alert.alert('MCP 已重载', `当前可用工具总数：${res.toolCount}`);
      await fetchHealth();
    } catch (e) {
      Alert.alert('重载失败', e instanceof Error ? e.message : '操作失败');
    } finally {
      setReloadingMcp(false);
    }
  };

  const handleTestChannel = async (id: NotificationChannelId) => {
    setTestingChannel(id);
    try {
      const { result } = await testChannel(id);
      Alert.alert(result.ok ? '推送成功' : '推送失败', result.ok ? '测试消息已发送。' : result.error || '发送失败');
    } catch (e) {
      Alert.alert('测试异常', e instanceof Error ? e.message : '发送失败');
    } finally {
      setTestingChannel(null);
    }
  };

  const tools = health?.tools ?? [];

  const filteredTools = useMemo(
    () => (riskFilter === 'all' ? tools : tools.filter((t) => t.riskTier === riskFilter)),
    [tools, riskFilter],
  );

  const groups = useMemo(() => {
    if (groupBy === 'security') {
      return RISK_ORDER.map((tier) => ({
        id: tier,
        label: RISK_META[tier].label,
        items: filteredTools.filter((t) => t.riskTier === tier),
      })).filter((g) => g.items.length > 0);
    }

    const map = new Map<string, { id: string; label: string; order: number; items: SystemToolInfo[] }>();
    for (const t of filteredTools) {
      const meta = resolveToolGroupLabel(t);
      const cur = map.get(meta.id) ?? { ...meta, items: [] };
      cur.items.push(t);
      map.set(meta.id, cur);
    }
    return [...map.values()].sort((a, b) => a.order - b.order);
  }, [filteredTools, groupBy]);

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const effectiveWechat = wechatStatus ?? health?.wechat ?? null;

  return (
    <View style={styles.root}>
      <View style={styles.topbar}>
        <Text style={styles.topTitle}>工具与通道</Text>
        <Pressable onPress={onOpenModelSettings} style={styles.modelBtn}>
          <SlidersHorizontal size={13} color={colors.inkPrimary} />
          <Text style={styles.modelBtnText}>模型设置</Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void doRefresh()} />}
      >
        {loading && !health ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.inkMuted} />
          </View>
        ) : (
          <>
            {/* Status Cards */}
            <View style={styles.statsGrid}>
              <Pressable onPress={onOpenModelSettings} style={styles.statCard}>
                <View style={styles.statHead}>
                  <Cpu size={13} color={colors.accentWarm} />
                  <Text style={styles.statLabel}>主对话模型</Text>
                </View>
                <Text numberOfLines={1} style={styles.statVal}>
                  {health?.model || '—'}
                </Text>
                <Text style={styles.statHint}>点此切换或配置密钥</Text>
              </Pressable>

              <View style={styles.statCard}>
                <Text style={styles.statLabel}>运行环境与工具</Text>
                <Text numberOfLines={1} style={styles.statVal}>
                  {health ? SANDBOX_LABEL[health.sandbox] : '—'}
                </Text>
                <Text style={styles.statHint}>已装配 {tools.length} 项能力</Text>
              </View>
            </View>

            {/* Personal WeChat Bot */}
            <WechatConnectCard
              status={effectiveWechat}
              onStatusChange={onWechatStatusChange}
              onOpenSession={onOpenSession}
            />

            {/* Notification Channels */}
            {health?.channels?.length ? (
              <View style={styles.sectionCard}>
                <View style={styles.sectionHead}>
                  <View style={styles.sectionTitleRow}>
                    <Bell size={14} color={colors.inkSecondary} />
                    <Text style={styles.sectionTitle}>手机外推通知通道</Text>
                  </View>
                </View>
                <View style={styles.channelList}>
                  {health.channels.map((ch) => (
                    <View key={ch.id} style={styles.channelRow}>
                      <View style={styles.channelLeft}>
                        <View
                          style={[
                            styles.dot,
                            { backgroundColor: ch.configured ? colors.online : colors.inkFaint },
                          ]}
                        />
                        <Text style={styles.channelName}>{ch.name}</Text>
                      </View>
                      {ch.configured ? (
                        <Pressable
                          disabled={testingChannel === ch.id}
                          onPress={() => void handleTestChannel(ch.id)}
                          style={styles.channelTestBtn}
                        >
                          <Send size={11} color={colors.inkPrimary} />
                          <Text style={styles.channelTestText}>
                            {testingChannel === ch.id ? '发送中' : '测试'}
                          </Text>
                        </Pressable>
                      ) : (
                        <Text style={styles.unconfigured}>未配置</Text>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Minimalist Tool Directory */}
            <View style={styles.sectionCard}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>已装配工具（{filteredTools.length}）</Text>
                <Pressable
                  disabled={reloadingMcp}
                  onPress={() => void handleReloadMcp()}
                  style={styles.reloadBtn}
                >
                  <RefreshCw size={12} color={colors.inkSecondary} />
                  <Text style={styles.reloadText}>{reloadingMcp ? '重载中' : '重载 MCP'}</Text>
                </Pressable>
              </View>

              <View style={styles.switchBar}>
                <Pressable
                  onPress={() => setGroupBy('function')}
                  style={[styles.switchPill, groupBy === 'function' && styles.switchPillActive]}
                >
                  <Text style={[styles.switchText, groupBy === 'function' && styles.switchTextActive]}>
                    按功能分组
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setGroupBy('security')}
                  style={[styles.switchPill, groupBy === 'security' && styles.switchPillActive]}
                >
                  <Text style={[styles.switchText, groupBy === 'security' && styles.switchTextActive]}>
                    按安全等级
                  </Text>
                </Pressable>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.riskRow}>
                <Pressable
                  onPress={() => setRiskFilter('all')}
                  style={[styles.riskChip, riskFilter === 'all' && styles.riskChipActive]}
                >
                  <Text style={[styles.riskChipText, riskFilter === 'all' && styles.riskChipTextActive]}>
                    全部 {tools.length}
                  </Text>
                </Pressable>
                {RISK_ORDER.map((tier) => {
                  const cnt = tools.filter((t) => t.riskTier === tier).length;
                  if (cnt === 0) return null;
                  const active = riskFilter === tier;
                  return (
                    <Pressable
                      key={tier}
                      onPress={() => setRiskFilter(tier)}
                      style={[
                        styles.riskChip,
                        { backgroundColor: active ? colors.inkPrimary : RISK_META[tier].bg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.riskChipText,
                          { color: active ? colors.white : RISK_META[tier].fg },
                        ]}
                      >
                        {RISK_META[tier].short} {cnt}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <View style={styles.groupList}>
                {groups.map((g) => {
                  const open = Boolean(expandedGroups[g.id]);
                  return (
                    <View key={g.id} style={styles.groupBox}>
                      <Pressable onPress={() => toggleGroup(g.id)} style={styles.groupHead}>
                        <View style={styles.groupLeft}>
                          {open ? (
                            <ChevronDown size={14} color={colors.inkMuted} />
                          ) : (
                            <ChevronRight size={14} color={colors.inkMuted} />
                          )}
                          <Text style={styles.groupTitle}>{g.label}</Text>
                        </View>
                        <Text style={styles.groupCount}>{g.items.length} 项</Text>
                      </Pressable>

                      {open ? (
                        <View style={styles.toolPillsWrap}>
                          {g.items.map((tool) => {
                            const rm = RISK_META[tool.riskTier];
                            return (
                              <View key={tool.name} style={styles.toolPill}>
                                <Text style={styles.toolPillName}>{getToolDisplayName(tool)}</Text>
                                <View style={[styles.toolRiskTag, { backgroundColor: rm.bg }]}>
                                  <Text style={[styles.toolRiskText, { color: rm.fg }]}>
                                    {tool.riskTier}
                                  </Text>
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            </View>
          </>
        )}
      </ScrollView>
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
  modelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  modelBtnText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    gap: 12,
    paddingBottom: 28,
  },
  centerBox: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  statsGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  statCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 14,
    padding: 12,
    gap: 4,
  },
  statHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  statLabel: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  statVal: {
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  statHint: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  sectionCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 15,
    padding: 14,
    gap: 10,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  channelList: {
    gap: 8,
  },
  channelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  channelLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  channelName: {
    fontSize: 13.5,
    color: colors.inkPrimary,
  },
  channelTestBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  channelTestText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  unconfigured: {
    fontSize: 12,
    color: colors.inkFaint,
  },
  reloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  reloadText: {
    fontSize: 11.5,
    color: colors.inkSecondary,
  },
  switchBar: {
    flexDirection: 'row',
    gap: 6,
  },
  switchPill: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
  },
  switchPillActive: {
    backgroundColor: colors.inkPrimary,
  },
  switchText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  switchTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  riskRow: {
    gap: 6,
  },
  riskChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  riskChipActive: {
    backgroundColor: colors.inkPrimary,
  },
  riskChipText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  riskChipTextActive: {
    color: colors.white,
  },
  groupList: {
    gap: 8,
  },
  groupBox: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 12,
    backgroundColor: colors.surfaceMuted,
    overflow: 'hidden',
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  groupLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  groupTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  groupCount: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  toolPillsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    paddingHorizontal: 11,
    paddingBottom: 11,
  },
  toolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  toolPillName: {
    fontSize: 12,
    color: colors.inkPrimary,
  },
  toolRiskTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  toolRiskText: {
    fontSize: 10,
    fontWeight: '600',
  },
});
