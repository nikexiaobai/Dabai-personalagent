import type { RiskTier, SystemToolInfo, ToolCallRecord } from '@dabai/shared';

export interface ToolDescription {
  label: string;
  detail?: string;
}

function clip(text: string, max = 32): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function strArg(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function formatHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? clip(u.pathname, 16) : '');
  } catch {
    return clip(rawUrl, 30);
  }
}

export function describeToolStep(tool: Pick<ToolCallRecord, 'name' | 'args'>): ToolDescription {
  const args = tool.args ?? {};
  const name = tool.name;

  if (name === 'get_current_time') return { label: '获取当前时间' };
  if (name === 'list_tasks') return { label: '查看待办与后台任务', detail: clip(strArg(args, 'query')) || undefined };
  if (name === 'create_task') return { label: '新建个人待办', detail: clip(strArg(args, 'title')) || undefined };
  if (name === 'dispatch_task') return { label: '派发后台任务', detail: clip(strArg(args, 'title')) || undefined };
  if (name === 'update_task') return { label: '更新待办任务', detail: clip(strArg(args, 'title', 'matchTitle', 'id')) || undefined };
  if (name === 'delete_task') return { label: '删除待办任务', detail: clip(strArg(args, 'id')) || undefined };
  if (name === 'sandbox_exec') return { label: '沙箱运行代码', detail: strArg(args, 'language', 'lang') || '代码' };
  if (name === 'sandbox_upload_file') return { label: '上传文件到沙箱', detail: clip(strArg(args, 'workspacePath', 'path')) || undefined };
  if (name === 'sandbox_read_file') return { label: '读取沙箱产物', detail: clip(strArg(args, 'sandboxPath', 'path')) || undefined };
  if (name === 'web_search') return { label: '搜索网页', detail: clip(strArg(args, 'query', 'q')) || undefined };
  if (name === 'web_fetch') {
    const u = strArg(args, 'url');
    return { label: '读取网页正文', detail: u ? formatHost(u) : undefined };
  }
  if (name === 'memory_search') return { label: '检索长期记忆', detail: clip(strArg(args, 'query')) || undefined };
  if (name === 'memory_read') return { label: '读取长期记忆', detail: clip(strArg(args, 'uri')) || undefined };
  if (name === 'memory_write') return { label: '记录长期记忆', detail: clip(strArg(args, 'fact', 'summary')) || undefined };
  if (name === 'list_workspace_files') return { label: '浏览工作区目录', detail: clip(strArg(args, 'path', 'dir')) || '根目录' };
  if (name === 'read_workspace_file') return { label: '读取工作区文件', detail: clip(strArg(args, 'path')) || undefined };
  if (name === 'write_workspace_file') return { label: '写入工作区文件', detail: clip(strArg(args, 'path')) || undefined };

  if (name.startsWith('mcp__mac_desktop__')) {
    const action = name.slice('mcp__mac_desktop__'.length);
    const appName = strArg(args, 'name', 'app', 'app_target');
    const map: Record<string, string> = {
      permissions: '检查桌面权限',
      app: '操作应用',
      window: '管理窗口',
      see: '查看屏幕元素',
      image: '截取屏幕画面',
      inspect_ui: '读取界面元素',
      click: '点击界面元素',
      type: '输入文字',
      press: '按下快捷键',
      scroll: '滚动界面',
      move: '移动鼠标',
      drag: '拖拽元素',
      dock: '操作程序坞',
      space: '切换桌面空间',
      menu: '操作应用菜单',
      dialog: '处理系统弹窗',
      clipboard: '读写剪贴板',
      paste: '粘贴文本',
      set_value: '设置控件值',
      select_text: '选中文本',
      verify_state: '确认界面状态',
      sleep: '短暂等待',
    };
    return { label: map[action] || `桌面操作 · ${action}`, detail: clip(appName) || undefined };
  }

  if (name.startsWith('mcp__local_browser__')) {
    const action = name.slice('mcp__local_browser__'.length);
    if (action === 'browser_navigate') {
      const u = strArg(args, 'url');
      return { label: '打开网页', detail: u ? formatHost(u) : undefined };
    }
    const map: Record<string, string> = {
      browser_navigate_back: '返回上一页',
      browser_snapshot: '读取网页结构',
      browser_take_screenshot: '截取网页画面',
      browser_click: '点击网页元素',
      browser_type: '网页输入文字',
      browser_fill_form: '填写表单',
      browser_press_key: '网页按键',
      browser_find: '网页查找',
      browser_tabs: '管理标签页',
      browser_wait_for: '等待网页加载',
      browser_select_option: '选择下拉项',
      browser_hover: '悬停元素',
      browser_drag: '拖拽元素',
      browser_resize: '调整视口',
      browser_handle_dialog: '处理网页弹窗',
      browser_console_messages: '查看控制台',
      browser_network_requests: '查看网络请求',
      browser_network_request: '查看请求详情',
      browser_close: '关闭浏览器',
      browser_file_upload: '网页上传文件',
      browser_drop: '拖入文件',
      browser_evaluate: '执行网页脚本',
      browser_run_code_unsafe: '运行浏览器脚本',
    };
    return { label: map[action] || `浏览器 · ${action.replace(/^browser_/, '')}` };
  }

  if (name.startsWith('mcp__')) {
    const parts = name.split('__');
    return { label: parts.slice(2).join(' · ') || name };
  }
  return { label: name };
}

export const RISK_ORDER: readonly RiskTier[] = ['L3', 'L2', 'L1', 'L0'];

export const RISK_META: Record<
  RiskTier,
  { short: string; label: string; desc: string; bg: string; fg: string }
> = {
  L3: {
    short: 'L3 高危',
    label: 'L3 高危审批',
    desc: '写文件、剪贴板、网页上传或脚本执行，每次调用须由你审批批准。',
    bg: 'rgba(220, 38, 38, 0.1)',
    fg: '#b91c1c',
  },
  L2: {
    short: 'L2 受控',
    label: 'L2 受控操作',
    desc: '操控 Mac 桌面、Chrome 浏览器或云沙箱，运行期间可随时暂停。',
    bg: 'rgba(217, 119, 6, 0.12)',
    fg: '#b45309',
  },
  L1: {
    short: 'L1 写入',
    label: 'L1 本地写入',
    desc: '仅写入本地长期记忆、待办或隔离沙箱文件。',
    bg: 'rgba(37, 99, 235, 0.1)',
    fg: '#1d4ed8',
  },
  L0: {
    short: 'L0 只读',
    label: 'L0 只读安全',
    desc: '纯读取和感知能力，不产生任何修改副作用。',
    bg: 'rgba(22, 163, 74, 0.11)',
    fg: '#15803d',
  },
};

export function resolveToolGroupLabel(tool: SystemToolInfo): { id: string; label: string; order: number } {
  if (tool.name.startsWith('mcp__mac_desktop__')) return { id: 'mcp:mac_desktop', label: 'Mac 本机桌面操控', order: 1 };
  if (tool.name.startsWith('mcp__local_browser__')) return { id: 'mcp:local_browser', label: '本机 Chrome 浏览器', order: 2 };
  if (tool.category === 'web' || tool.name.startsWith('web_')) return { id: 'web', label: '联网搜索与阅读', order: 3 };
  if (tool.category === 'sandbox' || tool.name.startsWith('sandbox_')) return { id: 'sandbox', label: '零密钥执行沙箱', order: 4 };
  if (tool.category === 'tasks' || tool.name.includes('_task')) return { id: 'tasks', label: '待办与后台任务', order: 5 };
  if (tool.category === 'workspace' || tool.name.includes('workspace')) return { id: 'workspace', label: '项目文件读写', order: 6 };
  if (tool.category === 'memory' || tool.name.startsWith('memory_')) return { id: 'memory', label: '长期记忆管理', order: 7 };
  if (tool.name.startsWith('mcp__')) {
    const server = tool.name.split('__')[1] || 'mcp';
    return { id: `mcp:${server}`, label: `外部 MCP · ${server}`, order: 8 };
  }
  return { id: 'system', label: '基础系统工具', order: 9 };
}

export function getToolDisplayName(tool: SystemToolInfo): string {
  if (tool.title && !tool.name.startsWith('mcp__')) return tool.title;
  return describeToolStep({ name: tool.name, args: {} }).label || tool.title || tool.name;
}
