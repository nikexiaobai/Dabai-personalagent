/** 工具页的分组元数据、风险分级说明与工具条目组件 */
import { Box, Brain, CheckSquare, Chrome, Clock, FolderOpen, Globe, Monitor, Plug, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { McpServerStatus, RiskTier, SystemHealth, SystemToolInfo } from '@dabai/shared';
import { describeToolStep } from '../../components/ToolActivityGroup';

export type GroupByMode = 'function' | 'security';
export type RiskFilter = 'all' | RiskTier;

export const SANDBOX_LABEL: Record<SystemHealth['sandbox'], string> = {
  e2b: 'E2B 云沙箱（零密钥隔离）',
  docker: '本地 Docker 沙箱',
  off: '已关闭',
};

export const RISK_META: Record<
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

export const RISK_ORDER: RiskTier[] = ['L3', 'L2', 'L1', 'L0'];

export interface FunctionGroupMeta {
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

export function resolveFunctionMeta(category: string | undefined, mcpServers?: McpServerStatus[]): FunctionGroupMeta {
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

export function GroupIcon({ kind }: { kind: FunctionGroupMeta['icon'] | RiskTier }) {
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

export function getFriendlyToolTitle(tool: SystemToolInfo): string {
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

export function ToolItem({ tool, categoryTag }: { tool: SystemToolInfo; categoryTag?: string }) {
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

export interface ToolGroupBucket {
  id: string;
  label: string;
  desc: string;
  icon: FunctionGroupMeta['icon'] | RiskTier;
  accentRisk?: RiskTier;
  tools: SystemToolInfo[];
  riskBreakdown: Array<{ tier: RiskTier; count: number }>;
}
