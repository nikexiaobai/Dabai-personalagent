import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Brain, Plus, Search, Sparkles, Trash2, X } from 'lucide-react-native';
import {
  VALID_MEMORY_SCENES,
  VALID_MEMORY_TIERS,
  type AgentProfile,
  type MemoryMeta,
  type MemoryScene,
  type MemoryScope,
  type MemoryTier,
} from '@dabai/shared';
import {
  deleteMemory,
  getMemoryDetail,
  governMemories,
  listMemories,
  saveMemory,
} from '../api/client';
import { colors } from '../theme';

interface MemoryScreenProps {
  agents: AgentProfile[];
}

const SCENE_LABEL: Record<MemoryScene, string> = {
  profile: '个人画像',
  project: '项目经验',
  intention: '近期意图',
};

const TIER_LABEL: Record<MemoryTier, string> = {
  L0: 'L0 常驻',
  L1: 'L1 摘要',
  L2: 'L2 按需',
};

interface MemoryDraft {
  isNew: boolean;
  uri: string;
  scope: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
}

export function MemoryScreen({ agents }: MemoryScreenProps) {
  const [memories, setMemories] = useState<MemoryMeta[]>([]);
  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [governing, setGoverning] = useState(false);

  const [draft, setDraft] = useState<MemoryDraft | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const customAgents = agents.filter((a) => !a.isDefault);

  const fetchMemories = useCallback(async () => {
    try {
      const list = await listMemories({
        scope: scopeFilter === 'all' ? undefined : scopeFilter,
        q: query.trim() || undefined,
      });
      setMemories(list);
    } catch {
      // keep previous list on transient error
    } finally {
      setLoading(false);
    }
  }, [scopeFilter, query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchMemories();
    }, 180);
    return () => clearTimeout(timer);
  }, [fetchMemories]);

  const doRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchMemories();
    } finally {
      setRefreshing(false);
    }
  };

  const handleGovern = async () => {
    setGoverning(true);
    try {
      const res = await governMemories();
      Alert.alert(
        '记忆治理完成',
        `清理过期条目 ${res.expiredRemoved} 条，精简目标 ${res.bulletsPruned} 条，合并重复 ${res.deduplicatedFiles} 个。`,
      );
      await fetchMemories();
    } catch (e) {
      Alert.alert('治理失败', e instanceof Error ? e.message : '操作失败');
    } finally {
      setGoverning(false);
    }
  };

  const openNew = () => {
    const scope: MemoryScope = scopeFilter === 'all' ? 'global' : scopeFilter;
    const slug = `note-${Date.now().toString(36)}`;
    const prefix =
      scope === 'global' ? 'dabai://profile/' : `dabai://agents/${scope.replace(/^agent:/, '')}/`;
    setDraft({
      isNew: true,
      uri: `${prefix}${slug}`,
      scope,
      scene: 'profile',
      tier: 'L1',
      summary: '',
      body: '',
    });
  };

  const openEdit = async (meta: MemoryMeta) => {
    setDetailLoading(true);
    try {
      const detail = await getMemoryDetail(meta.uri);
      setDraft({
        isNew: false,
        uri: detail.meta.uri,
        scope: detail.meta.scope,
        scene: detail.meta.scene,
        tier: detail.meta.tier,
        summary: detail.meta.summary,
        body: detail.content,
        expectedVersion: detail.meta.version,
      });
    } catch (e) {
      Alert.alert('加载失败', e instanceof Error ? e.message : '无法读取记忆正文');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSave = async () => {
    if (!draft || !draft.uri.trim() || !draft.summary.trim() || saving) return;
    setSaving(true);
    try {
      await saveMemory({
        uri: draft.uri.trim(),
        scope: draft.scope,
        scene: draft.scene,
        tier: draft.tier,
        summary: draft.summary.trim(),
        body: draft.body,
        expectedVersion: draft.expectedVersion,
      });
      setDraft(null);
      await fetchMemories();
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '保存异常');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (uri: string) => {
    Alert.alert('删除记忆', '确定永久删除这条长期记忆吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteMemory(uri);
            setDraft(null);
            await fetchMemories();
          } catch (e) {
            Alert.alert('删除失败', e instanceof Error ? e.message : '删除失败');
          }
        },
      },
    ]);
  };

  const scopeLabel = (scope: MemoryScope): string => {
    if (scope === 'global') return '全局';
    const agentId = scope.slice('agent:'.length);
    return agents.find((a) => a.id === agentId)?.name || agentId;
  };

  return (
    <View style={styles.root}>
      <View style={styles.topbar}>
        <Text style={styles.topTitle}>长期记忆</Text>
        <View style={styles.topActions}>
          <Pressable disabled={governing} onPress={() => void handleGovern()} style={styles.ghostBtn}>
            <Sparkles size={13} color={colors.accentWarm} />
            <Text style={styles.ghostText}>{governing ? '治理中' : '治理'}</Text>
          </Pressable>
          <Pressable onPress={openNew} style={styles.addBtn}>
            <Plus size={15} color={colors.white} />
            <Text style={styles.addBtnText}>新建</Text>
          </Pressable>
        </View>
      </View>

      {/* Search */}
      <View style={styles.searchWrap}>
        <Search size={15} color={colors.inkMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索中文关键词、偏好或项目经验..."
          placeholderTextColor={colors.inkFaint}
          style={styles.searchInput}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8}>
            <X size={14} color={colors.inkMuted} />
          </Pressable>
        ) : null}
      </View>

      {/* Scope Filter */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scopeBar}
        contentContainerStyle={styles.scopeContent}
      >
        <Pressable
          onPress={() => setScopeFilter('all')}
          style={[styles.scopeChip, scopeFilter === 'all' && styles.scopeChipActive]}
        >
          <Text style={[styles.scopeText, scopeFilter === 'all' && styles.scopeTextActive]}>全部</Text>
        </Pressable>
        <Pressable
          onPress={() => setScopeFilter('global')}
          style={[styles.scopeChip, scopeFilter === 'global' && styles.scopeChipActive]}
        >
          <Text style={[styles.scopeText, scopeFilter === 'global' && styles.scopeTextActive]}>
            全局记忆
          </Text>
        </Pressable>
        {customAgents.map((a) => {
          const sc: MemoryScope = `agent:${a.id}`;
          return (
            <Pressable
              key={a.id}
              onPress={() => setScopeFilter(sc)}
              style={[styles.scopeChip, scopeFilter === sc && styles.scopeChipActive]}
            >
              <Text style={[styles.scopeText, scopeFilter === sc && styles.scopeTextActive]}>
                {a.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void doRefresh()} />}
      >
        {loading || detailLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.inkMuted} />
          </View>
        ) : memories.length === 0 ? (
          <View style={styles.emptyBox}>
            <Brain size={32} color={colors.inkFaint} />
            <Text style={styles.emptyTitle}>暂无匹配记忆</Text>
            <Text style={styles.emptyDesc}>大白会在日常对话后自动沉淀你的偏好与经验，也可手动新建。</Text>
          </View>
        ) : (
          memories.map((m) => (
            <Pressable key={m.uri} onPress={() => void openEdit(m)} style={styles.card}>
              <View style={styles.cardTop}>
                <View style={styles.badges}>
                  <View style={styles.tierPill}>
                    <Text style={styles.tierText}>{TIER_LABEL[m.tier]}</Text>
                  </View>
                  <View style={styles.scenePill}>
                    <Text style={styles.sceneText}>{SCENE_LABEL[m.scene]}</Text>
                  </View>
                  <Text style={styles.scopeBadge}>{scopeLabel(m.scope)}</Text>
                </View>
                <Text style={styles.versionText}>v{m.version}</Text>
              </View>
              <Text style={styles.summary}>{m.summary}</Text>
              <Text numberOfLines={1} style={styles.uriText}>
                {m.uri}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>

      {/* Memory Detail / Editor Modal */}
      <Modal visible={Boolean(draft)} transparent animationType="slide" onRequestClose={() => setDraft(null)}>
        <View style={styles.modalOverlay}>
          <SafeAreaView style={styles.modalSheet} edges={['top', 'bottom']}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle}>{draft?.isNew ? '新建长期记忆' : '编辑记忆'}</Text>
              <View style={styles.modalHeadRight}>
                {draft && !draft.isNew ? (
                  <Pressable onPress={() => handleDelete(draft.uri)} hitSlop={8}>
                    <Trash2 size={18} color={colors.danger} />
                  </Pressable>
                ) : null}
                <Pressable onPress={() => setDraft(null)} hitSlop={8}>
                  <X size={20} color={colors.inkSecondary} />
                </Pressable>
              </View>
            </View>

            {draft ? (
              <ScrollView contentContainerStyle={styles.formScroll}>
                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>记忆摘要</Text>
                  <TextInput
                    value={draft.summary}
                    onChangeText={(v) => setDraft((p) => (p ? { ...p, summary: v } : p))}
                    placeholder="一句话概括这条记忆"
                    style={styles.input}
                  />
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>记忆分类</Text>
                  <View style={styles.segRow}>
                    {VALID_MEMORY_SCENES.map((sc) => (
                      <Pressable
                        key={sc}
                        onPress={() => setDraft((p) => (p ? { ...p, scene: sc } : p))}
                        style={[styles.segBtn, draft.scene === sc && styles.segBtnActive]}
                      >
                        <Text style={[styles.segText, draft.scene === sc && styles.segTextActive]}>
                          {SCENE_LABEL[sc]}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>注入层级</Text>
                  <View style={styles.segRow}>
                    {VALID_MEMORY_TIERS.map((tier) => (
                      <Pressable
                        key={tier}
                        onPress={() => setDraft((p) => (p ? { ...p, tier } : p))}
                        style={[styles.segBtn, draft.tier === tier && styles.segBtnActive]}
                      >
                        <Text style={[styles.segText, draft.tier === tier && styles.segTextActive]}>
                          {TIER_LABEL[tier]}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>详细内容（Markdown）</Text>
                  <TextInput
                    value={draft.body}
                    onChangeText={(v) => setDraft((p) => (p ? { ...p, body: v } : p))}
                    multiline
                    placeholder="记录背景、偏好、约束或长期结论..."
                    style={[styles.input, styles.bodyArea]}
                  />
                </View>

                <Text style={styles.uriFooter}>URI：{draft.uri}</Text>
              </ScrollView>
            ) : null}

            <View style={styles.modalFooter}>
              <Pressable onPress={() => setDraft(null)} style={styles.cancelBtn}>
                <Text style={styles.cancelText}>取消</Text>
              </Pressable>
              <Pressable
                disabled={!draft?.summary.trim() || saving}
                onPress={() => void handleSave()}
                style={[styles.saveBtn, (!draft?.summary.trim() || saving) && { opacity: 0.45 }]}
              >
                <Text style={styles.saveText}>{saving ? '保存中...' : '保存记忆'}</Text>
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
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ghostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  ghostText: {
    fontSize: 12,
    color: colors.inkSecondary,
    fontWeight: '500',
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
  searchWrap: {
    marginHorizontal: 14,
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 12,
    paddingHorizontal: 11,
    height: 40,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.inkPrimary,
    paddingVertical: 0,
  },
  scopeBar: {
    maxHeight: 46,
    marginTop: 8,
  },
  scopeContent: {
    paddingHorizontal: 14,
    alignItems: 'center',
    gap: 6,
  },
  scopeChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  scopeChipActive: {
    backgroundColor: colors.inkPrimary,
  },
  scopeText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  scopeTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 24,
  },
  centerBox: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 52,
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
    paddingHorizontal: 20,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 14,
    padding: 13,
    gap: 7,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  badges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  tierPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: colors.accentWarmSoft,
  },
  tierText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#b45309',
  },
  scenePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: colors.hover,
  },
  sceneText: {
    fontSize: 11,
    color: colors.inkSecondary,
  },
  scopeBadge: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  versionText: {
    fontSize: 11,
    color: colors.inkMuted,
    fontFamily: 'monospace',
  },
  summary: {
    fontSize: 14.5,
    fontWeight: '500',
    color: colors.inkPrimary,
    lineHeight: 21,
  },
  uriText: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: colors.inkMuted,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(28, 25, 23, 0.36)',
  },
  modalSheet: {
    flex: 1,
    marginTop: 46,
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
  modalHeadRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  formScroll: {
    padding: 16,
    gap: 12,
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
  bodyArea: {
    minHeight: 160,
    textAlignVertical: 'top',
  },
  segRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: colors.inkPrimary,
    borderColor: colors.inkPrimary,
  },
  segText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  segTextActive: {
    color: colors.white,
    fontWeight: '500',
  },
  uriFooter: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: colors.inkMuted,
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
});
