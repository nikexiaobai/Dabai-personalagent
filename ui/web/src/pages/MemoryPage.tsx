import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Edit3, Plus, Search, Trash2, X } from 'lucide-react';
import type { MemoryDetail, MemoryMeta, MemoryScene, MemoryTier } from '@dabai/shared';
import { deleteMemory, getMemoryDetail, listMemories, saveMemory } from '../api/chat';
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
  L1: '常用背景',
  L2: '用到再查',
};

const TIER_OPTIONS: Array<{ value: MemoryTier; label: string }> = [
  { value: 'L0', label: '始终记住 · 每次聊天都带上' },
  { value: 'L1', label: '常用背景 · 开聊时自动参考' },
  { value: 'L2', label: '用到再查 · 聊到相关话题再翻看' },
];

interface DraftMemory {
  isNew: boolean;
  uri: string;
  scene: MemoryScene;
  tier: MemoryTier;
  summary: string;
  body: string;
  expectedVersion?: number;
}

export function MemoryPage() {
  const [items, setItems] = useState<MemoryMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [sceneFilter, setSceneFilter] = useState<'all' | MemoryScene>('all');
  const [query, setQuery] = useState('');
  const [selectedUri, setSelectedUri] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryDetail | null>(null);
  const [draft, setDraft] = useState<DraftMemory | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async (keepSelection?: string | null) => {
    try {
      const list = await listMemories();
      setItems(list);
      setError(null);
      const nextUri =
        keepSelection && list.some((m) => m.uri === keepSelection)
          ? keepSelection
          : list[0]?.uri ?? null;
      setSelectedUri(nextUri);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载记忆失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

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
    const q = query.trim().toLowerCase();
    return items.filter((m) => {
      if (sceneFilter !== 'all' && m.scene !== sceneFilter) return false;
      if (!q) return true;
      return m.uri.toLowerCase().includes(q) || m.summary.toLowerCase().includes(q);
    });
  }, [items, sceneFilter, query]);

  const openCreate = () => {
    setError(null);
    setDraft({
      isNew: true,
      uri: 'dabai://projects/custom-note',
      scene: 'project',
      tier: 'L1',
      summary: '',
      body: '# 标题\n- 在这里记录希望 Dabai 长期记住的信息...\n',
    });
  };

  const openEdit = () => {
    if (!detail) return;
    setError(null);
    setDraft({
      isNew: false,
      uri: detail.meta.uri,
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

  const handleDelete = async (uri: string) => {
    try {
      await deleteMemory(uri);
      setDraft(null);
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
          <button type="button" onClick={openCreate} className="memory-page__primary-btn">
            <Plus size={15} />
            <span>新建记忆</span>
          </button>
        </div>

        {error && <div className="memory-page__error">{error}</div>}

        <div className="memory-page__toolbar">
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

          <label className="memory-page__search">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索记忆标题或摘要..."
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
