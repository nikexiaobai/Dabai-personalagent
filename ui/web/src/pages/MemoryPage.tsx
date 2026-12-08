import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Edit3, Globe, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { AgentProfile, MemoryDetail, MemoryMeta, MemoryScene, MemoryScope, MemoryTier } from '@dabai/shared';
import { deleteMemory, getMemoryDetail, governMemories, listMemories, saveMemory } from '../api/chat';
import { MarkdownContent } from '../components/MarkdownContent';
import './MemoryPage.scss';

const SCENE_LABELS: Record<'all' | MemoryScene, string> = {
  all: '全部',
  profile: '个人偏好',
  project: '项目经验',
  intention: '近期目标',
};

const TIER_LABELS: Record<MemoryTier, string> = {
  L0: '始终记住',
  L1: '只带摘要',
  L2: '隐藏归档',
};

const TIER_OPTIONS: Array<{ value: MemoryTier; label: string }> = [
  { value: 'L0', label: '始终记住 · 每次带完整正文' },
  { value: 'L1', label: '只带摘要 · 只给一句话，需要再翻全文' },
  { value: 'L2', label: '隐藏归档 · 平时不占空间，搜关键词才出现' },
];

interface DraftMemory {
  isNew: boolean;
  uri: string;
  scope: MemoryScope;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
}

interface MemoryPageProps {
  agents?: AgentProfile[];
}

export function MemoryPage({ agents = [] }: MemoryPageProps) {
  const [items, setItems] = useState<MemoryMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [sceneFilter, setSceneFilter] = useState<'all' | MemoryScene>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const scopeWrapRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [selectedUri, setSelectedUri] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryDetail | null>(null);
  const [draft, setDraft] = useState<DraftMemory | null>(null);
  const [saving, setSaving] = useState(false);
  const [governing, setGoverning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const customAgents = useMemo(() => agents.filter((a) => !a.isDefault), [agents]);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (scopeWrapRef.current && !scopeWrapRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') setScopeMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [scopeMenuOpen]);

  const scopeOptions = useMemo<Array<{ value: 'all' | MemoryScope; label: string }>>(
    () => [
      { value: 'all', label: '全部范围' },
      { value: 'global', label: '全局共享' },
      ...customAgents.map((a) => ({ value: `agent:${a.id}` as MemoryScope, label: `${a.name} 私有` })),
    ],
    [customAgents],
  );

  const activeScopeLabel =
    scopeOptions.find((o) => o.value === scopeFilter)?.label ?? '全部范围';

  const formatScopeLabel = useCallback(
    (scope: MemoryScope): string => {
      if (scope === 'global') return '全局共享';
      const id = scope.replace(/^agent:/, '');
      const found = customAgents.find((a) => a.id === id);
      return found ? `${found.name} 私有` : `助手私有 (${id})`;
    },
    [customAgents],
  );

  const loadList = useCallback(
    async (keepSelection?: string | null, opts?: { scope?: 'all' | MemoryScope; q?: string }) => {
      const targetScope = opts?.scope ?? scopeFilter;
      const targetQuery = opts?.q ?? query;
      try {
        const list = await listMemories({
          scope: targetScope === 'all' ? undefined : targetScope,
          q: targetQuery.trim() || undefined,
        });
        setItems(list);
        setError(null);
        setSelectedUri((prev) => {
          const desired = keepSelection !== undefined ? keepSelection : prev;
          if (desired && list.some((m) => m.uri === desired)) return desired;
          return list[0]?.uri ?? null;
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : '加载记忆失败');
      } finally {
        setLoading(false);
      }
    },
    [scopeFilter, query],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList();
    }, query.trim() ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [loadList, query]);

  useEffect(() => {
    if (!selectedUri) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    getMemoryDetail(selectedUri)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : '读取记忆详情失败');
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUri]);

  const filtered = useMemo(() => {
    return items.filter((m) => {
      if (sceneFilter !== 'all' && m.scene !== sceneFilter) return false;
      return true;
    });
  }, [items, sceneFilter]);

  const openCreate = () => {
    setError(null);
    const defaultScope: MemoryScope = scopeFilter === 'all' ? 'global' : scopeFilter;
    const defaultUri =
      defaultScope === 'global'
        ? 'dabai://projects/custom-note'
        : `dabai://agents/${defaultScope.replace(/^agent:/, '')}/note`;
    setDraft({
      isNew: true,
      uri: defaultUri,
      scope: defaultScope,
      scene: 'project',
      tier: 'L1',
      summary: '',
      body: '# 标题\n- 在这里记录希望长期记住的信息...\n',
    });
  };

  const openEdit = () => {
    if (!detail) return;
    setError(null);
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
  };

  const handleSave = async () => {
    if (!draft || !draft.uri.trim() || !draft.summary.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const normalizedUri = draft.uri.trim().startsWith('dabai://')
        ? draft.uri.trim()
        : `dabai://${draft.uri.trim().replace(/^\/+/, '')}`;
      const saved = await saveMemory({
        uri: normalizedUri,
        scope: draft.scope,
        scene: draft.scene,
        tier: draft.tier,
        summary: draft.summary.trim(),
        body: draft.body,
        expectedVersion: draft.isNew ? undefined : draft.expectedVersion,
      });
      setDraft(null);
      await loadList(saved.uri);
      const fresh = await getMemoryDetail(saved.uri);
      setDetail(fresh);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleGovern = async () => {
    if (governing) return;
    setGoverning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await governMemories();
      const total = res.expiredRemoved + res.bulletsPruned + res.deduplicatedFiles;
      setNotice(
        total > 0
          ? `记忆整理完成：清理 ${res.expiredRemoved} 条过期记忆、${res.bulletsPruned} 条过期目标，去重 ${res.deduplicatedFiles} 篇。`
          : '记忆很整洁，暂无过期条目或重复内容需要清理。',
      );
      await loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : '记忆整理失败');
    } finally {
      setGoverning(false);
    }
  };

  const handleDelete = async (uri: string) => {
    setError(null);
    setNotice(null);
    try {
      await deleteMemory(uri);
      setDraft(null);
      setDetail((cur) => (cur?.meta.uri === uri ? null : cur));
      setNotice('已彻底删除该条记忆（数据库与本地文件均已清理）。');
      await loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败');
    }
  };

  return (
    <main className="memory-page">
      <div className="memory-page__inner">
        <div className="memory-page__head">
          <div>
            <h1>长期记忆</h1>
            <p>大白记住的偏好、项目背景和近期目标，你可以随时查看、修改或补充。</p>
          </div>
          <div className="memory-page__head-actions">
            <button
              type="button"
              disabled={governing}
              onClick={() => void handleGovern()}
              className="memory-page__ghost-btn"
            >
              <Sparkles size={14} />
              <span>{governing ? '整理中...' : '整理过期记忆'}</span>
            </button>
            <button type="button" onClick={openCreate} className="memory-page__primary-btn">
              <Plus size={15} />
              <span>新建记忆</span>
            </button>
          </div>
        </div>

        {notice && <div className="memory-page__notice">{notice}</div>}
        {error && <div className="memory-page__error">{error}</div>}

        <div className="memory-page__toolbar">
          <div className="memory-page__toolbar-left">
            <div className="memory-page__filters">
              {(['all', 'profile', 'project', 'intention'] as const).map((scene) => (
                <button
                  key={scene}
                  type="button"
                  onClick={() => setSceneFilter(scene)}
                  className={sceneFilter === scene ? 'is-active' : ''}
                >
                  {SCENE_LABELS[scene]}
                </button>
              ))}
            </div>

            <div ref={scopeWrapRef} className="memory-page__scope-wrap">
              <button
                type="button"
                onClick={() => setScopeMenuOpen((v) => !v)}
                className={`memory-page__scope-trigger${scopeFilter !== 'all' ? ' is-active' : ''}${scopeMenuOpen ? ' is-open' : ''}`}
                aria-label="按助手范围筛选记忆"
                aria-expanded={scopeMenuOpen}
              >
                <Globe size={12} />
                <span>{activeScopeLabel}</span>
                <ChevronDown size={12} className="memory-page__scope-chevron" />
              </button>
              {scopeMenuOpen && (
                <div className="memory-page__scope-menu">
                  {scopeOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setScopeFilter(opt.value);
                        setScopeMenuOpen(false);
                      }}
                      className={`memory-page__scope-item${scopeFilter === opt.value ? ' is-selected' : ''}`}
                    >
                      <span>{opt.label}</span>
                      {scopeFilter === opt.value && <Check size={13} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <label className="memory-page__search">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="全文搜索中文关键词或摘要..."
            />
          </label>
        </div>

        <div className="memory-page__split">
          {/* Left: Memory list */}
          <section className="memory-page__list">
            {loading ? (
              <div className="memory-page__empty">正在加载记忆索引...</div>
            ) : filtered.length === 0 ? (
              <div className="memory-page__empty">暂无匹配的记忆条目</div>
            ) : (
              filtered.map((item) => {
                const active = !draft?.isNew && selectedUri === item.uri;
                return (
                  <button
                    key={item.uri}
                    type="button"
                    onClick={() => {
                      setDraft(null);
                      setSelectedUri(item.uri);
                    }}
                    className={`memory-page__card${active ? ' is-active' : ''}`}
                  >
                    <div className="memory-page__card-top">
                      <code className="memory-page__uri">{item.uri}</code>
                      <span className={`memory-page__tier memory-page__tier--${item.tier}`}>
                        {TIER_LABELS[item.tier]}
                      </span>
                    </div>
                    <p className="memory-page__summary">{item.summary}</p>
                    <div className="memory-page__meta">
                      <span>{formatScopeLabel(item.scope)}</span>
                      <span>{SCENE_LABELS[item.scene]}</span>
                      <span>第 {item.version} 版</span>
                      <span>查阅 {item.hitCount} 次</span>
                    </div>
                  </button>
                );
              })
            )}
          </section>

          {/* Right: Reader or Editor */}
          <section className="memory-page__viewer">
            {draft ? (
              <div className="memory-page__editor">
                <div className="memory-page__viewer-head">
                  <h2>{draft.isNew ? '新建记忆条目' : '编辑记忆'}</h2>
                  <div className="memory-page__viewer-actions">
                    <button
                      type="button"
                      onClick={() => setDraft(null)}
                      className="memory-page__ghost-btn"
                    >
                      <X size={14} /> 取消
                    </button>
                    <button
                      type="button"
                      disabled={saving || !draft.uri.trim() || !draft.summary.trim()}
                      onClick={() => void handleSave()}
                      className="memory-page__primary-btn"
                    >
                      <Check size={14} />
                      <span>
                        {saving
                          ? '保存中...'
                          : draft.isNew
                            ? '创建记忆'
                            : '保存修改'}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="memory-page__form">
                  <div className="memory-page__field">
                    <label>记忆路径（唯一标识）</label>
                    <input
                      value={draft.uri}
                      disabled={!draft.isNew}
                      onChange={(e) => setDraft({ ...draft, uri: e.target.value })}
                      placeholder="dabai://projects/my-note"
                    />
                  </div>

                  <div className="memory-page__form-row">
                    <div className="memory-page__field">
                      <label>可见范围（角色隔离）</label>
                      <select
                        value={draft.scope}
                        onChange={(e) => setDraft({ ...draft, scope: e.target.value as MemoryScope })}
                      >
                        <option value="global">全局共享（所有助手可见）</option>
                        {customAgents.map((a) => (
                          <option key={a.id} value={`agent:${a.id}`}>
                            仅「{a.name}」私有
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="memory-page__field">
                      <label>归属分类</label>
                      <select
                        value={draft.scene}
                        onChange={(e) =>
                          setDraft({ ...draft, scene: e.target.value as MemoryScene })
                        }
                      >
                        <option value="profile">个人偏好</option>
                        <option value="project">项目经验</option>
                        <option value="intention">近期目标</option>
                      </select>
                    </div>
                  </div>

                  <div className="memory-page__field">
                    <label>记住方式</label>
                    <select
                      value={draft.tier}
                      onChange={(e) => setDraft({ ...draft, tier: e.target.value as MemoryTier })}
                    >
                      {TIER_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="memory-page__field">
                    <label>一句话摘要（方便大白快速找到这条记忆）</label>
                    <input
                      value={draft.summary}
                      onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
                      placeholder="简明概括这条记忆的核心内容"
                    />
                  </div>

                  <div className="memory-page__field memory-page__field--grow">
                    <label>详细内容（支持 Markdown）</label>
                    <textarea
                      rows={12}
                      value={draft.body}
                      onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            ) : detail ? (
              <div className="memory-page__reader">
                <div className="memory-page__viewer-head">
                  <div className="memory-page__viewer-title">
                    <code>{detail.meta.uri}</code>
                    <div className="memory-page__badges">
                      <span className={`memory-page__tier memory-page__tier--${detail.meta.tier}`}>
                        {TIER_LABELS[detail.meta.tier]}
                      </span>
                      <span className="memory-page__pill">{formatScopeLabel(detail.meta.scope)}</span>
                      <span className="memory-page__pill">{SCENE_LABELS[detail.meta.scene]}</span>
                      <span className="memory-page__pill">第 {detail.meta.version} 版</span>
                      <span className="memory-page__pill">大白已查阅 {detail.meta.hitCount} 次</span>
                    </div>
                  </div>
                  <div className="memory-page__viewer-actions">
                    <button type="button" onClick={openEdit} className="memory-page__ghost-btn">
                      <Edit3 size={14} /> 编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(detail.meta.uri)}
                      className="memory-page__danger-btn"
                      title="删除此记忆"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <p className="memory-page__viewer-summary">{detail.meta.summary}</p>
                <div className="memory-page__viewer-body">
                  <MarkdownContent content={detail.content} />
                </div>
              </div>
            ) : (
              <div className="memory-page__empty">选择左侧一条记忆查看或编辑，或点击右上角新建。</div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
