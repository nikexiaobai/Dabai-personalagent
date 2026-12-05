import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MessageSquare, Settings, SlidersHorizontal, SquarePen, Trash2, X } from 'lucide-react-native';
import type { AgentProfile, SessionSummary } from '@dabai/shared';
import { colors } from '../theme';
import { AgentAvatar } from './AgentAvatar';

function formatScheduleTag(agent: AgentProfile): string | null {
  const s = agent.schedule;
  if (!s?.enabled) return null;
  if (s.repeat === 'interval') return `每 ${s.intervalMinutes || 60} 分钟`;
  return `${s.repeat === 'weekdays' ? '工作日' : '每天'} ${s.time}`;
}

interface SessionDrawerProps {
  visible: boolean;
  agents: AgentProfile[];
  sessions: SessionSummary[];
  activeId?: string;
  serverUrl: string;
  ownerToken: string;
  onClose: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onSaveConfig: (url: string, token: string) => void;
  onOpenModelSettings?: () => void;
}

export function SessionDrawer({
  visible,
  agents,
  sessions,
  activeId,
  serverUrl,
  ownerToken,
  onClose,
  onSelect,
  onCreate,
  onDelete,
  onSaveConfig,
  onOpenModelSettings,
}: SessionDrawerProps) {
  const [editingConfig, setEditingConfig] = useState(false);
  const [urlDraft, setUrlDraft] = useState(serverUrl);
  const [tokenDraft, setTokenDraft] = useState(ownerToken);

  const dabaiAgent = agents.find((a) => a.isDefault || a.id === 'dabai') ?? null;
  const dabaiName = dabaiAgent?.name?.trim() || '大白';
  const customAgents = agents.filter((a) => !a.isDefault);
  const dabaiSessions = sessions.filter((s) => (!s.agentId || s.agentId === 'dabai') && !s.isWorker);
  const sessionStatusMap = new Map(sessions.map((s) => [s.id, s.status]));

  useEffect(() => {
    setUrlDraft(serverUrl);
    setTokenDraft(ownerToken);
  }, [serverUrl, ownerToken, visible]);

  const commitConfig = () => {
    onSaveConfig(urlDraft, tokenDraft);
    setEditingConfig(false);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <SafeAreaView style={styles.drawer} edges={['top', 'bottom', 'left']}>
          {/* Brand Header */}
          <View style={styles.header}>
            <View style={styles.brand}>
              <AgentAvatar avatar={dabaiAgent?.avatar ?? 'dabai'} size={36} />
              <View>
                <Text style={styles.name}>{dabaiName}</Text>
                <Text style={styles.tag}>{dabaiAgent?.tagline?.trim() || '个人助手'}</Text>
              </View>
            </View>
            <Pressable onPress={onClose} style={styles.iconBtn} hitSlop={8}>
              <X size={20} color={colors.inkSecondary} />
            </Pressable>
          </View>

          {/* New Chat Button */}
          <View style={styles.newWrap}>
            <Pressable
              onPress={() => {
                onCreate();
                onClose();
              }}
              style={({ pressed }) => [styles.newBtn, pressed && { opacity: 0.8 }]}
            >
              <SquarePen size={15} color={colors.inkPrimary} />
              <Text style={styles.newBtnText}>和{dabaiName}新聊</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {customAgents.length > 0 && (
              <>
                <Text style={styles.sectionTitle}>专项助手</Text>
                {customAgents.map((agent) => {
                  const sid = agent.sessionId;
                  const active = Boolean(sid && sid === activeId);
                  const roleStatus = sid ? sessionStatusMap.get(sid) : undefined;
                  const running = roleStatus === 'running';
                  const awaiting = roleStatus === 'awaiting_approval';
                  const subText = formatScheduleTag(agent) || agent.tagline;
                  return (
                    <Pressable
                      key={agent.id}
                      onPress={() => {
                        if (sid) {
                          onSelect(sid);
                          onClose();
                        }
                      }}
                      style={[styles.roleItem, active && styles.itemActive]}
                    >
                      <AgentAvatar avatar={agent.avatar} size={30} />
                      <View style={styles.roleInfo}>
                        <Text numberOfLines={1} style={[styles.itemTitle, active && styles.itemTitleActive]}>
                          {agent.name}
                        </Text>
                        {subText ? (
                          <Text numberOfLines={1} style={styles.roleSub}>
                            {subText}
                          </Text>
                        ) : null}
                      </View>
                      {running ? (
                        <View style={styles.runningDot} />
                      ) : awaiting ? (
                        <View style={styles.approvalPill}>
                          <Text style={styles.approvalPillText}>待审</Text>
                        </View>
                      ) : agent.unreadCount > 0 ? (
                        <View style={styles.unreadBadge}>
                          <Text style={styles.unreadText}>{agent.unreadCount}</Text>
                        </View>
                      ) : null}
                    </Pressable>
                  );
                })}
              </>
            )}

            <Text style={[styles.sectionTitle, customAgents.length > 0 && styles.sectionSpaced]}>
              大白对话
            </Text>

            {dabaiSessions.map((s) => {
              const active = s.id === activeId;
              const running = s.status === 'running';
              const awaiting = s.status === 'awaiting_approval';
              return (
                <Pressable
                  key={s.id}
                  onPress={() => {
                    onSelect(s.id);
                    onClose();
                  }}
                  style={[styles.item, active && styles.itemActive]}
                >
                  <View style={styles.itemLeft}>
                    {running || awaiting ? (
                      <View style={styles.runningDot} />
                    ) : (
                      <MessageSquare size={14} color={colors.inkMuted} />
                    )}
                    <Text numberOfLines={1} style={[styles.itemTitle, active && styles.itemTitleActive]}>
                      {s.title}
                    </Text>
                  </View>
                  {dabaiSessions.length > 1 && (
                    <Pressable onPress={() => onDelete(s.id)} hitSlop={10} style={styles.delBtn}>
                      <Trash2 size={14} color={colors.inkMuted} />
                    </Pressable>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Brain Server URL Settings */}
          <View style={styles.footer}>
            {editingConfig ? (
              <View style={styles.configBox}>
                <Text style={styles.configLabel}>Brain 地址（局域网 IP / Tailscale）</Text>
                <TextInput
                  value={urlDraft}
                  onChangeText={setUrlDraft}
                  placeholder="http://192.168.1.x:8787"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.configInput}
                />
                <Text style={styles.configLabel}>Owner Token（未设可留空）</Text>
                <TextInput
                  value={tokenDraft}
                  onChangeText={setTokenDraft}
                  placeholder="可选口令"
                  secureTextEntry
                  autoCapitalize="none"
                  style={styles.configInput}
                />
                <View style={styles.configActions}>
                  <Pressable onPress={() => setEditingConfig(false)} style={styles.cancelBtn}>
                    <Text style={styles.cancelText}>取消</Text>
                  </Pressable>
                  <Pressable onPress={commitConfig} style={styles.saveBtn}>
                    <Text style={styles.saveText}>保存并重连</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={styles.footerBar}>
                <Pressable onPress={() => setEditingConfig(true)} style={styles.footerRow}>
                  <View style={styles.footerLeft}>
                    <View style={styles.statusDot} />
                    <Text numberOfLines={1} style={styles.footerText}>
                      {serverUrl.replace(/^https?:\/\//, '')}
                    </Text>
                  </View>
                  <Settings size={15} color={colors.inkMuted} />
                </Pressable>
                {onOpenModelSettings ? (
                  <Pressable
                    onPress={() => {
                      onClose();
                      onOpenModelSettings();
                    }}
                    style={styles.modelShortcutBtn}
                    hitSlop={6}
                  >
                    <SlidersHorizontal size={15} color={colors.inkSecondary} />
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>
        </SafeAreaView>

        <Pressable style={styles.backdrop} onPress={onClose} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    flexDirection: 'row',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(28, 25, 23, 0.3)',
  },
  drawer: {
    width: '80%',
    maxWidth: 300,
    backgroundColor: colors.sidebar,
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logo: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  name: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  tag: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  iconBtn: {
    padding: 6,
  },
  newWrap: {
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  newBtnText: {
    fontSize: 13.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  sectionTitle: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  sectionSpaced: {
    marginTop: 10,
  },
  roleItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: 10,
    gap: 9,
  },
  roleInfo: {
    flex: 1,
    gap: 2,
  },
  roleSub: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  unreadBadge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.white,
  },
  approvalPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: colors.accentWarmSoft,
  },
  approvalPillText: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.accentWarm,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 10,
    paddingBottom: 16,
    gap: 4,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderRadius: 10,
    gap: 8,
  },
  itemActive: {
    backgroundColor: colors.active,
  },
  itemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  itemTitle: {
    fontSize: 13.5,
    color: colors.inkSecondary,
    flex: 1,
  },
  itemTitleActive: {
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  runningDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginHorizontal: 3,
    backgroundColor: colors.accentWarm,
  },
  delBtn: {
    padding: 4,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    padding: 12,
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  footerRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modelShortcutBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.online,
  },
  footerText: {
    fontSize: 12,
    color: colors.inkMuted,
    flex: 1,
  },
  configBox: {
    gap: 6,
  },
  configLabel: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  configInput: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12.5,
    color: colors.inkPrimary,
  },
  configActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 4,
  },
  cancelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  cancelText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  saveBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.inkPrimary,
  },
  saveText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.white,
  },
});
