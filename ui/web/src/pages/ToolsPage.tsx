import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Box,
  Brain,
  CheckSquare,
  ChevronRight,
  Chrome,
  Clock,
  Cpu,
  FolderOpen,
  Globe,
  Monitor,
  Pencil,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  McpServerConfigView,
  McpServerStatus,
  NotificationChannelId,
  RiskTier,
  SystemHealth,
  SystemToolInfo,
} from '@dabai/shared';
import {
  deleteMcpServer,
  getSystemHealth,
  listMcpServers,
  reloadMcpServers,
  testChannel,
  toggleMcpServer,
} from '../api/chat';
import { McpServerModal } from '../components/McpServerModal';
import { describeToolStep } from '../components/ToolActivityGroup';
import { WechatConnectCard } from '../components/WechatConnectCard';
import './ToolsPage.scss';

interface ToolsPageProps {
  onGoChat: () => void;
  onOpenSession?: (sessionId: string) => void;
}

type GroupByMode = 'function' | 'security';
type RiskFilter = 'all' | RiskTier;

const SANDBOX_LABEL: Record<SystemHealth['sandbox'], string> = {
  e2b: 'E2B 云沙箱（零密钥隔离）',
  docker: '本地 Docker 沙箱',
  off: '已关闭',
};

const RISK_META: Record<
  RiskTier,
  { short: string; label: string; desc: string; order: number }
> = {
  L3: {
    short: 'L3 高危审批',
    label: 'L3 高危审批',
    desc: '涉及写入项目文件、读写剪贴板、网页上传文件或执行脚本，每次调用必须经你确认批准后才会执行。',
    order: 0,
  },
  L2: {
    short: 'L2 受控操作',
    label: 'L2 受控操作',
    desc: '操控本机桌面软件、Chrome 浏览器或云端隔离沙箱；受角色白名单限制，执行期间可随时点击停止。',
    order: 1,
  },
  L1: {
    short: 'L1 本地写入',
    label: 'L1 本地写入',
    desc: '仅写入本地长期记忆或上传文件到隔离沙箱，范围受限且可回溯，不会修改项目源码或对外发消息。',
    order: 2,
  },
  L0: {
    short: 'L0 只读安全',
    label: 'L0 只读安全',
    desc: '纯读取与感知操作（查时间、看屏幕、读网页、搜记忆、列目录），不产生任何修改副作用，默认自动放行。',
    order: 3,
  },
};

const RISK_ORDER: RiskTier[] = ['L3', 'L2', 'L1', 'L0'];

interface FunctionGroupMeta {
  id: string;
  label: string;
  desc: string;
  order: number;
  icon: 'desktop' | 'browser' | 'web' | 'sandbox' | 'workspace' | 'memory' | 'tasks' | 'system' | 'mcp';
}

const BUILTIN_CATEGORY_META: Record<string, FunctionGroupMeta> = {
  'mcp:mac_desktop': {
    id: 'mcp:mac_desktop',
    label: 'Mac 本机桌面操控',
    desc: '截屏、读取窗口与无障碍元素、启动或切换应用、模拟点击与键盘输入。',
    order: 1,
    icon: 'desktop',
  },
  'mcp:local_browser': {
    id: 'mcp:local_browser',
    label: '本机 Chrome 浏览器',
    desc: '驱动本地 Chrome 打开网页、读取页面结构快照、点击填表与网页截图。',
    order: 2,
    icon: 'browser',
  },
  web: {
    id: 'web',
    label: '联网搜索与阅读',
    desc: '内置免浏览器检索与防注入网页正文读取（含 SSRF 防护）。',
    order: 3,
    icon: 'web',
  },
  sandbox: {
    id: 'sandbox',
    label: '零密钥执行沙箱',
    desc: '在独立云端或 Docker 隔离环境中运行代码并与沙箱互传文件。',
    order: 4,
    icon: 'sandbox',
  },
  workspace: {
    id: 'workspace',
    label: '项目文件读写',
    desc: '访问当前工作区目录与文件（严禁接触 .env、数据库与越界路径）。',
    order: 5,
    icon: 'workspace',
  },
  memory: {
    id: 'memory',
    label: '长期记忆管理',
    desc: '中文全文检索、按需读取与主动记录三层角色隔离长期记忆。',
    order: 6,
    icon: 'memory',
  },
  tasks: {
    id: 'tasks',
    label: '待办任务管理',
    desc: '查看、新建、更新、勾选完成与删除个人待办任务，实时同步到侧边栏与任务页。',
    order: 7,
    icon: 'tasks',
  },
  system: {
    id: 'system',
    label: '基础系统工具',
    desc: '提供时间等基础上下文只读查询能力。',
    order: 8,
    icon: 'system',
  },
};

function resolveFunctionMeta(category: string | undefined, mcpServers?: McpServerStatus[]): FunctionGroupMeta {
  const key = category || 'system';
  if (BUILTIN_CATEGORY_META[key]) return BUILTIN_CATEGORY_META[key];
  if (key.startsWith('mcp:')) {
    const serverId = key.slice(4);
    const srv = mcpServers?.find((s) => s.id === serverId);
    return {
      id: key,
      label: srv?.name || `外部扩展 · ${serverId}`,
      desc: `来自外部 MCP 服务（${serverId}）动态加载的工具能力。`,
      order: 20,
      icon: 'mcp',
    };
  }
  return {
    id: key,
    label: key,
    desc: '其他已装配工具能力。',
    order: 99,
    icon: 'mcp',
  };
}

function GroupIcon({ kind }: { kind: FunctionGroupMeta['icon'] | RiskTier }) {
  switch (kind) {
    case 'desktop':
      return <Monitor size={15} />;
    case 'browser':
      return <Chrome size={15} />;
    case 'web':
      return <Globe size={15} />;
    case 'sandbox':
      return <Box size={15} />;
    case 'workspace':
      return <FolderOpen size={15} />;
    case 'memory':
      return <Brain size={15} />;
    case 'tasks':
      return <CheckSquare size={15} />;
    case 'system':
      return <Clock size={15} />;
    case 'L3':
      return <ShieldAlert size={15} />;
    case 'L2':
    case 'L1':
    case 'L0':
      return <ShieldCheck size={15} />;
    default:
      return <Plug size={15} />;
  }
}

function getFriendlyToolTitle(tool: SystemToolInfo): string {
  if (!tool.name.startsWith('mcp__') && tool.title) {
    return tool.title.replace(/（需审批）$/, '');
  }
  const desc = describeToolStep({
    id: tool.name,
    name: tool.name,
    riskTier: tool.riskTier,
    args: {},
    status: 'success',
  });
  return desc.label || tool.title || tool.name;
}

function ToolItem({ tool, categoryTag }: { tool: SystemToolInfo; categoryTag?: string }) {
  const friendlyTitle = getFriendlyToolTitle(tool);

  return (
    <div className="tools-page__tool-pill">
      <div className="tools-page__tool-pill-left">
        <span className="tools-page__tool-title">{friendlyTitle}</span>
        {categoryTag && <span className="tools-page__cat-tag">{categoryTag}</span>}
      </div>
      <span className={`tools-page__risk tools-page__risk--${tool.riskTier}`}>
        {RISK_META[tool.riskTier]?.short ?? tool.riskTier}
      </span>
    </div>
  );
}

interface ToolGroupBucket {
  id: string;
  label: string;
  desc: string;
  icon: FunctionGroupMeta['icon'] | RiskTier;
  accentRisk?: RiskTier;
  tools: SystemToolInfo[];
  riskBreakdown: Array<{ tier: RiskTier; count: number }>;
}

export function ToolsPage({ onGoChat, onOpenSession }: ToolsPageProps) {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<NotificationChannelId | null>(null);
  const [reloadingMcp, setReloadingMcp] = useState(false);
  const [mcpConfigs, setMcpConfigs] = useState<McpServerConfigView[]>([]);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<McpServerConfigView | null>(null);
  const [mcpBusyId, setMcpBusyId] = useState<string | null>(null);

  // 分组视角与双维度筛选
  const [groupBy, setGroupBy] = useState<GroupByMode>('function');
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});

  const load = async () => {
    setLoading(true);
    try {
      const [data, mcpRes] = await Promise.all([
        getSystemHealth(),
        listMcpServers().catch(() => ({ servers: [], configs: [] as McpServerConfigView[] })),
      ]);
      setHealth(data);
      setMcpConfigs(mcpRes.configs);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法获取运行态信息');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleReloadMcp = async () => {
    setReloadingMcp(true);
    setError(null);
    setNotice(null);
    try {
      const res = await reloadMcpServers();
      await load();
      const connected = res.servers.filter((s) => s.status === 'connected').length;
      setNotice(`MCP 配置已重载：当前已连接 ${connected} 个服务，共装配 ${res.toolCount} 项工具。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '重载 MCP 失败');
    } finally {
      setReloadingMcp(false);
    }
  };

  const handleToggleMcp = async (srv: McpServerStatus) => {
    setMcpBusyId(srv.id);
    setError(null);
    setNotice(null);
    try {
      const nextEnabled = !srv.enabled;
      const res = await toggleMcpServer(srv.id, nextEnabled);
      setMcpConfigs(res.configs);
      await load();
      setNotice(`已${nextEnabled ? '启用' : '停用'} MCP 服务「${srv.name}」，当前共装配 ${res.toolCount} 项工具。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换 MCP 状态失败');
    } finally {
      setMcpBusyId(null);
    }
  };

  const handleDeleteMcp = async (srv: McpServerStatus) => {
    if (!window.confirm(`确定移除 MCP 服务「${srv.name}」吗？`)) return;
    setMcpBusyId(srv.id);
    setError(null);
    setNotice(null);
    try {
      const res = await deleteMcpServer(srv.id);
      setMcpConfigs(res.configs);
      await load();
      setNotice(`已移除 MCP 服务「${srv.name}」，当前共装配 ${res.toolCount} 项工具。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '移除 MCP 失败');
    } finally {
      setMcpBusyId(null);
    }
  };

  const handleTestChannel = async (id: NotificationChannelId, name: string) => {
    setTestingId(id);
    setError(null);
    setNotice(null);
    try {
      await testChannel(id);
      setNotice(`已向「${name}」发送测试通知，请在目标客户端查收。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '测试发送失败');
    } finally {
      setTestingId(null);
    }
  };

  // 全量各安全等级统计
  const riskCounts = useMemo(() => {
    const counts: Record<RiskTier, number> = { L0: 0, L1: 0, L2: 0, L3: 0 };
    for (const t of health?.tools ?? []) {
      if (t.riskTier in counts) counts[t.riskTier] += 1;
    }
    return counts;
  }, [health?.tools]);

  // 全量功能领域列表（用于功能胶囊筛选）
  const categoryOptions = useMemo(() => {
    const map = new Map<string, { meta: FunctionGroupMeta; count: number }>();
    for (const t of health?.tools ?? []) {
      const meta = resolveFunctionMeta(t.category, health?.mcpServers);
      const prev = map.get(meta.id);
      if (prev) prev.count += 1;
      else map.set(meta.id, { meta, count: 1 });
    }
    return [...map.values()].sort((a, b) => a.meta.order - b.meta.order);
  }, [health?.tools, health?.mcpServers]);

  // 交叉过滤后的工具列表
  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (health?.tools ?? []).filter((t) => {
      if (riskFilter !== 'all' && t.riskTier !== riskFilter) return false;
      const catId = resolveFunctionMeta(t.category, health?.mcpServers).id;
      if (categoryFilter !== 'all' && catId !== categoryFilter) return false;
      if (!q) return true;
      const friendly = getFriendlyToolTitle(t).toLowerCase();
      return (
        t.name.toLowerCase().includes(q) ||
        friendly.includes(q) ||
        (t.title || '').toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [health?.tools, health?.mcpServers, riskFilter, categoryFilter, query]);

  // 按当前视角构造分组桶
  const groups = useMemo<ToolGroupBucket[]>(() => {
    const makeBreakdown = (list: SystemToolInfo[]) =>
      RISK_ORDER.map((tier) => ({
        tier,
        count: list.filter((x) => x.riskTier === tier).length,
      })).filter((x) => x.count > 0);

    if (groupBy === 'security') {
      return RISK_ORDER.map((tier) => {
        const list = filteredTools.filter((t) => t.riskTier === tier);
        const meta = RISK_META[tier];
        return {
          id: `risk:${tier}`,
          label: meta.label,
          desc: meta.desc,
          icon: tier,
          accentRisk: tier,
          tools: list,
          riskBreakdown: [],
        };
      }).filter((g) => g.tools.length > 0);
    }

    const bucketMap = new Map<string, { meta: FunctionGroupMeta; tools: SystemToolInfo[] }>();
    for (const t of filteredTools) {
      const meta = resolveFunctionMeta(t.category, health?.mcpServers);
      const existing = bucketMap.get(meta.id);
      if (existing) existing.tools.push(t);
      else bucketMap.set(meta.id, { meta, tools: [t] });
    }

    return [...bucketMap.values()]
      .sort((a, b) => a.meta.order - b.meta.order)
      .map(({ meta, tools: list }) => ({
        id: `fn:${meta.id}`,
        label: meta.label,
        desc: meta.desc,
        icon: meta.icon,
        // 组内按安全风险从高到低排，高危工具优先一眼看到
        tools: [...list].sort((a, b) => RISK_META[a.riskTier].order - RISK_META[b.riskTier].order),
        riskBreakdown: makeBreakdown(list),
      }));
  }, [filteredTools, groupBy, health?.mcpServers]);

  const isFiltering = riskFilter !== 'all' || categoryFilter !== 'all' || query.trim().length > 0;

  const isGroupCollapsed = (group: ToolGroupBucket): boolean => {
    if (isFiltering) return false;
    if (group.id in collapsedMap) return collapsedMap[group.id];
    // 默认收起超过 8 项的大分组，保持页面一眼尽览全貌；小分组与安全视角 L3 默认展开
    if (group.accentRisk === 'L3') return false;
    return group.tools.length > 8;
  };

  const toggleGroup = (group: ToolGroupBucket) => {
    const current = isGroupCollapsed(group);
    setCollapsedMap((prev) => ({ ...prev, [group.id]: !current }));
  };

  const setAllCollapsed = (collapsed: boolean) => {
    const next: Record<string, boolean> = {};
    for (const g of groups) next[g.id] = collapsed;
    setCollapsedMap(next);
  };

  const allExpanded = groups.length > 0 && groups.every((g) => !isGroupCollapsed(g));

  return (
    <main className="tools-page">
      <div className="tools-page__inner">
        <div className="tools-page__head">
          <div>
            <h1>工具与沙箱</h1>
            <p>按功能领域与安全等级查看全部已装配能力，高危操作均由 L3 审批门禁保护。</p>
          </div>
          <div className="tools-page__head-actions">
            <button type="button" onClick={() => void load()} className="tools-page__ghost-btn">
              <RefreshCw size={14} className={loading ? 'tools-page__spin' : ''} />
              <span>刷新状态</span>
            </button>
            <button type="button" onClick={onGoChat} className="tools-page__primary-btn">
              <span>去对话调用</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </div>

        {notice && <div className="tools-page__notice">{notice}</div>}
        {error && <div className="tools-page__error">{error}</div>}

        {health && (
          <>
            {/* Status overview */}
            <section className="tools-page__stats">
              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Cpu size={14} /> 主对话模型
                </div>
                <div className="tools-page__stat-value">{health.model}</div>
                <div className="tools-page__stat-sub">
                  {health.mode === 'llm' ? '真实模型在线' : '本地模拟模式'}
                </div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Wrench size={14} /> 工具调度模型
                </div>
                <div className="tools-page__stat-value">{health.toolModel}</div>
                <div className="tools-page__stat-sub">引擎：{health.runtime}</div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Box size={14} /> 执行沙箱（runner）
                </div>
                <div className="tools-page__stat-value">{SANDBOX_LABEL[health.sandbox]}</div>
                <div className="tools-page__stat-sub">零明文密钥 · 仅与 brain 通信</div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <ShieldCheck size={14} /> 已加载资产
                </div>
                <div className="tools-page__stat-value">{health.tools.length} 项工具</div>
                <div className="tools-page__stat-sub">
                  {health.memories} 条长期记忆 · {health.agents} 个助手角色
                </div>
              </div>
            </section>

            {/* Personal WeChat Bot Bidirectional Channel */}
            <WechatConnectCard
              initialStatus={health.wechat}
              onOpenSession={onOpenSession}
              onStatusChange={(next) => {
                setHealth((prev) =>
                  prev
                    ? {
                        ...prev,
                        wechat: next,
                        channels: prev.channels?.map((c) =>
                          c.id === 'wechat' ? { ...c, configured: next.connected } : c,
                        ),
                      }
                    : prev,
                );
              }}
            />

            {/* Tool catalog header + dual-dimension controls */}
            <div className="tools-page__section-head">
              <div className="tools-page__catalog-title">
                <h2 className="tools-page__section-title">已装配工具清单</h2>
                <span className="tools-page__catalog-count">
                  {filteredTools.length === health.tools.length
                    ? `共 ${health.tools.length} 项`
                    : `已筛选 ${filteredTools.length} / ${health.tools.length} 项`}
                </span>
              </div>

              <div className="tools-page__catalog-actions">
                <div className="tools-page__segmented" role="tablist" aria-label="分组方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={groupBy === 'function'}
                    onClick={() => setGroupBy('function')}
                    className={groupBy === 'function' ? 'is-active' : ''}
                  >
                    按功能分组
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={groupBy === 'security'}
                    onClick={() => setGroupBy('security')}
                    className={groupBy === 'security' ? 'is-active' : ''}
                  >
                    按安全等级
                  </button>
                </div>

                {!isFiltering && groups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAllCollapsed(allExpanded)}
                    className="tools-page__text-btn"
                  >
                    {allExpanded ? '全部收起' : '全部展开'}
                  </button>
                )}
              </div>
            </div>

            {/* 双维度筛选栏：安全等级 + 功能领域 + 搜索 */}
            <section className="tools-page__toolbar">
              <div className="tools-page__filter-row">
                <span className="tools-page__filter-label">安全性</span>
                <div className="tools-page__chips">
                  <button
                    type="button"
                    onClick={() => setRiskFilter('all')}
                    className={`tools-page__chip${riskFilter === 'all' ? ' is-active' : ''}`}
                  >
                    全部 <span>{health.tools.length}</span>
                  </button>
                  {RISK_ORDER.map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => setRiskFilter((prev) => (prev === tier ? 'all' : tier))}
                      className={`tools-page__chip tools-page__chip--${tier}${riskFilter === tier ? ' is-active' : ''}`}
                    >
                      {RISK_META[tier].short} <span>{riskCounts[tier]}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="tools-page__filter-row">
                <span className="tools-page__filter-label">功能域</span>
                <div className="tools-page__chips">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('all')}
                    className={`tools-page__chip${categoryFilter === 'all' ? ' is-active' : ''}`}
                  >
                    全部领域
                  </button>
                  {categoryOptions.map(({ meta, count }) => (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => setCategoryFilter((prev) => (prev === meta.id ? 'all' : meta.id))}
                      className={`tools-page__chip${categoryFilter === meta.id ? ' is-active' : ''}`}
                    >
                      {meta.label} <span>{count}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="tools-page__search-wrap">
                <Search size={14} className="tools-page__search-icon" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索工具名称、中文功能或用途（如：截屏、剪贴板、网页、沙箱）..."
                  className="tools-page__search"
                />
                {isFiltering && (
                  <button
                    type="button"
                    onClick={() => {
                      setRiskFilter('all');
                      setCategoryFilter('all');
                      setQuery('');
                    }}
                    className="tools-page__reset-btn"
                  >
                    重置筛选
                  </button>
                )}
              </div>
            </section>

            {/* 分组工具列表 */}
            {groups.length === 0 ? (
              <div className="tools-page__empty-filter">
                没有匹配当前筛选条件的工具，点击「重置筛选」查看全部 {health.tools.length} 项能力。
              </div>
            ) : (
              <div className="tools-page__groups">
                {groups.map((group) => {
                  const collapsed = isGroupCollapsed(group);
                  return (
                    <section
                      key={group.id}
                      className={`tools-page__group${group.accentRisk ? ` tools-page__group--${group.accentRisk}` : ''}`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleGroup(group)}
                        className="tools-page__group-head"
                        aria-expanded={!collapsed}
                      >
                        <div className="tools-page__group-left">
                          <span
                            className={`tools-page__group-icon${group.accentRisk ? ` tools-page__group-icon--${group.accentRisk}` : ''}`}
                          >
                            <GroupIcon kind={group.icon} />
                          </span>
                          <div className="tools-page__group-info">
                            <div className="tools-page__group-title-row">
                              <span className="tools-page__group-title">{group.label}</span>
                              <span className="tools-page__group-count">{group.tools.length} 项</span>
                            </div>
                            <p className="tools-page__group-desc">{group.desc}</p>
                          </div>
                        </div>

                        <div className="tools-page__group-right">
                          {group.riskBreakdown.length > 0 && (
                            <div className="tools-page__mini-risks">
                              {group.riskBreakdown.map((item) => (
                                <span
                                  key={item.tier}
                                  className={`tools-page__mini-risk tools-page__mini-risk--${item.tier}`}
                                >
                                  {item.tier} · {item.count}
                                </span>
                              ))}
                            </div>
                          )}
                          <ChevronRight
                            size={16}
                            className={`tools-page__group-chevron${collapsed ? '' : ' is-open'}`}
                          />
                        </div>
                      </button>

                      {!collapsed && (
                        <div className="tools-page__tool-grid">
                          {group.tools.map((tool) => (
                            <ToolItem
                              key={tool.name}
                              tool={tool}
                              categoryTag={
                                groupBy === 'security'
                                  ? resolveFunctionMeta(tool.category, health.mcpServers).label
                                  : undefined
                              }
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {/* MCP External Servers */}
            <div className="tools-page__section-head">
              <h2 className="tools-page__section-title">外部 MCP 扩展服务（接入后微信端与网页端同步生效）</h2>
              <div className="tools-page__section-actions">
                <button
                  type="button"
                  onClick={() => {
                    setEditingMcp(null);
                    setMcpModalOpen(true);
                  }}
                  className="tools-page__primary-btn tools-page__primary-btn--sm"
                >
                  <Plus size={13} />
                  <span>添加 MCP 服务</span>
                </button>
                <button
                  type="button"
                  disabled={reloadingMcp}
                  onClick={() => void handleReloadMcp()}
                  className="tools-page__ghost-btn tools-page__ghost-btn--sm"
                >
                  <RefreshCw size={12} className={reloadingMcp ? 'tools-page__spin' : ''} />
                  <span>{reloadingMcp ? '重载中...' : '重载 MCP'}</span>
                </button>
              </div>
            </div>
            {health.mcpServers && health.mcpServers.length > 0 ? (
              <section className="tools-page__grid">
                {health.mcpServers.map((srv) => {
                  const cfg = mcpConfigs.find((c) => c.id === srv.id) ?? null;
                  const busy = mcpBusyId === srv.id;
                  return (
                    <article key={srv.id} className="tools-page__card">
                      <div className="tools-page__card-top">
                        <span className="tools-page__ch-name">
                          <Plug size={14} /> {srv.name}
                        </span>
                        <span
                          className={`tools-page__risk ${
                            srv.status === 'connected'
                              ? 'tools-page__risk--L0'
                              : srv.status === 'error'
                                ? 'tools-page__risk--L3'
                                : 'tools-page__risk--L1'
                          }`}
                        >
                          {srv.status === 'connected'
                            ? `已连接 · ${srv.toolCount} 工具`
                            : srv.status === 'error'
                              ? '连接异常'
                              : '已禁用'}
                        </span>
                      </div>
                      <p className="tools-page__desc">
                        {srv.error
                          ? srv.error
                          : `传输协议：${srv.transport}${cfg?.url ? ` · ${cfg.url}` : ''}，已自动同步至网页端与个人微信 Bot。`}
                      </p>
                      <div className="tools-page__ch-foot">
                        <code>{srv.id}</code>
                        <div className="tools-page__mcp-actions">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleToggleMcp(srv)}
                            className="tools-page__ghost-btn tools-page__ghost-btn--sm"
                          >
                            <Power size={12} />
                            <span>{srv.enabled ? '停用' : '启用'}</span>
                          </button>
                          {cfg && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditingMcp(cfg);
                                setMcpModalOpen(true);
                              }}
                              className="tools-page__ghost-btn tools-page__ghost-btn--sm"
                            >
                              <Pencil size={12} />
                              <span>编辑</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteMcp(srv)}
                            className="tools-page__ghost-btn tools-page__ghost-btn--sm tools-page__ghost-btn--danger"
                            aria-label={`移除 ${srv.name}`}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </section>
            ) : (
              <div className="tools-page__mcp-empty">
                尚未配置外部 MCP 服务。点击右上角「添加 MCP 服务」，即可一键接入瑞幸咖啡、麦当劳、肯德基社区版或任意标准 HTTP / stdio MCP 工具生态。
              </div>
            )}

            {/* External Notification Channels */}
            {health.channels && health.channels.length > 0 && (
              <>
                <h2 className="tools-page__section-title">外推通知通道（brain/vault 密钥隔离）</h2>
                <section className="tools-page__grid">
                  {health.channels.map((ch) => (
                    <article key={ch.id} className="tools-page__card">
                      <div className="tools-page__card-top">
                        <span className="tools-page__ch-name">
                          <Bell size={14} /> {ch.name}
                        </span>
                        <span
                          className={`tools-page__risk ${ch.configured ? 'tools-page__risk--L0' : 'tools-page__risk--L1'}`}
                        >
                          {ch.configured ? '已配置' : '未配置'}
                        </span>
                      </div>
                      <p className="tools-page__desc">{ch.hint}</p>
                      <div className="tools-page__ch-foot">
                        <code>{ch.id}</code>
                        <button
                          type="button"
                          disabled={!ch.configured || testingId !== null}
                          onClick={() => void handleTestChannel(ch.id, ch.name)}
                          className="tools-page__ghost-btn tools-page__ghost-btn--sm"
                        >
                          <Send size={12} />
                          <span>{testingId === ch.id ? '发送中...' : '发送测试'}</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              </>
            )}
          </>
        )}
      </div>

      <McpServerModal
        open={mcpModalOpen}
        editing={editingMcp}
        onClose={() => setMcpModalOpen(false)}
        onSaved={(msg) => {
          setNotice(msg);
          void load();
        }}
      />
    </main>
  );
}
