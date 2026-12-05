import { useState } from 'react';
import { Check, ChevronRight, CircleAlert, Loader2, ShieldAlert } from 'lucide-react';
import type { ToolCallRecord } from '@dabai/shared';
import './ToolActivityGroup.scss';

export interface ActivityStep {
  tool: ToolCallRecord;
  thought?: string;
}

interface ToolDescription {
  label: string;
  detail?: string;
}

function clip(text: string, max = 38): string {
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
    return u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? clip(u.pathname, 18) : '');
  } catch {
    return clip(rawUrl, 34);
  }
}

export function describeToolStep(tool: ToolCallRecord): ToolDescription {
  const args = tool.args ?? {};
  const name = tool.name;

  // 内置工具
  if (name === 'get_current_time') return { label: '获取当前时间' };
  if (name === 'list_tasks') return { label: '查看待办与后台任务', detail: clip(strArg(args, 'query')) || undefined };
  if (name === 'create_task') return { label: '新建个人待办', detail: clip(strArg(args, 'title')) || undefined };
  if (name === 'dispatch_task') return { label: '派发后台 Worker 任务', detail: clip(strArg(args, 'title')) || undefined };
  if (name === 'update_task') return { label: '更新待办任务', detail: clip(strArg(args, 'title', 'matchTitle', 'id')) || undefined };
  if (name === 'delete_task') return { label: '删除待办任务', detail: clip(strArg(args, 'id')) || undefined };
  if (name === 'sandbox_exec') {
    const lang = strArg(args, 'language', 'lang') || '代码';
    return { label: '沙箱运行代码', detail: lang };
  }
  if (name === 'sandbox_upload_file') {
    return { label: '上传文件到沙箱', detail: clip(strArg(args, 'workspacePath', 'path')) || undefined };
  }
  if (name === 'sandbox_read_file') {
    return { label: '读取沙箱产物', detail: clip(strArg(args, 'sandboxPath', 'path')) || undefined };
  }
  if (name === 'web_search') {
    return { label: '搜索网页', detail: clip(strArg(args, 'query', 'q')) || undefined };
  }
  if (name === 'web_fetch') {
    const u = strArg(args, 'url');
    return { label: '读取网页正文', detail: u ? formatHost(u) : undefined };
  }
  if (name === 'memory_search') {
    return { label: '检索长期记忆', detail: clip(strArg(args, 'query')) || undefined };
  }
  if (name === 'memory_read') {
    return { label: '读取长期记忆', detail: clip(strArg(args, 'uri')) || undefined };
  }
  if (name === 'memory_write') {
    return { label: '记录长期记忆', detail: clip(strArg(args, 'fact', 'summary')) || undefined };
  }
  if (name === 'list_workspace_files') {
    return { label: '浏览工作区目录', detail: clip(strArg(args, 'path', 'dir')) || '根目录' };
  }
  if (name === 'read_workspace_file') {
    return { label: '读取工作区文件', detail: clip(strArg(args, 'path')) || undefined };
  }
  if (name === 'write_workspace_file') {
    return { label: '写入工作区文件', detail: clip(strArg(args, 'path')) || undefined };
  }

  // Mac 本机桌面操控 MCP（@steipete/peekaboo）
  if (name.startsWith('mcp__mac_desktop__')) {
    const action = name.slice('mcp__mac_desktop__'.length);
    const appName = strArg(args, 'name', 'app', 'app_target');
    if (action === 'permissions') return { label: '检查 Mac 桌面权限' };
    if (action === 'app') {
      const sub = strArg(args, 'action');
      const verb =
        sub === 'launch' || sub === 'open'
          ? '打开应用'
          : sub === 'quit'
            ? '退出应用'
            : sub === 'switch' || sub === 'focus'
              ? '切换应用'
              : sub === 'list'
                ? '查看运行中的应用'
                : '操作应用';
      return { label: verb, detail: clip(appName) || undefined };
    }
    if (action === 'window') {
      const sub = strArg(args, 'action');
      return { label: sub === 'list' ? '查看应用窗口' : '调整应用窗口', detail: clip(appName) || undefined };
    }
    if (action === 'see') return { label: '查看屏幕与界面元素', detail: clip(appName) || undefined };
    if (action === 'image') return { label: '截取屏幕画面', detail: clip(appName) || undefined };
    if (action === 'inspect_ui') return { label: '读取界面元素', detail: clip(appName) || undefined };
    if (action === 'click') {
      const target = strArg(args, 'query', 'on', 'coords');
      return { label: '点击界面元素', detail: clip(target, 24) || undefined };
    }
    if (action === 'type') {
      return { label: '输入文字', detail: clip(strArg(args, 'text'), 24) || undefined };
    }
    if (action === 'press') {
      const keys = Array.isArray(args.keys) ? args.keys.join(' ') : strArg(args, 'key');
      return { label: '按下键盘快捷键', detail: clip(keys, 24) || undefined };
    }
    if (action === 'scroll') return { label: '滚动界面', detail: clip(strArg(args, 'direction')) || undefined };
    if (action === 'move') return { label: '移动鼠标指针' };
    if (action === 'drag') return { label: '拖拽元素' };
    if (action === 'dock') return { label: '操作程序坞' };
    if (action === 'space') return { label: '管理桌面空间' };
    if (action === 'menu') return { label: '操作应用菜单', detail: clip(appName) || undefined };
    if (action === 'dialog') return { label: '处理系统弹窗' };
    if (action === 'clipboard') return { label: '访问系统剪贴板' };
    if (action === 'paste') return { label: '粘贴文本内容' };
    if (action === 'set_value') return { label: '设置控件内容' };
    if (action === 'select_text') return { label: '选中界面文本' };
    if (action === 'verify_state') return { label: '确认界面状态', detail: clip(appName) || undefined };
    if (action === 'sleep') return { label: '短暂等待界面响应' };
    return { label: `桌面操作 · ${action}`, detail: clip(appName) || undefined };
  }

  // 本机 Chrome 浏览器 MCP（@playwright/mcp）
  if (name.startsWith('mcp__local_browser__')) {
    const action = name.slice('mcp__local_browser__'.length);
    if (action === 'browser_navigate') {
      const u = strArg(args, 'url');
      return { label: '打开网页', detail: u ? formatHost(u) : undefined };
    }
    if (action === 'browser_navigate_back') return { label: '返回上一页' };
    if (action === 'browser_snapshot') return { label: '读取网页结构' };
    if (action === 'browser_take_screenshot') return { label: '截取网页画面' };
    if (action === 'browser_click') {
      return { label: '点击网页元素', detail: clip(strArg(args, 'element', 'ref'), 24) || undefined };
    }
    if (action === 'browser_type') {
      return { label: '网页输入文字', detail: clip(strArg(args, 'text', 'element'), 24) || undefined };
    }
    if (action === 'browser_fill_form') {
      return { label: '批量填写表单' };
    }
    if (action === 'browser_press_key') {
      return { label: '网页按键', detail: clip(strArg(args, 'key'), 20) || undefined };
    }
    if (action === 'browser_find') {
      return { label: '在网页中查找', detail: clip(strArg(args, 'text', 'query'), 24) || undefined };
    }
    if (action === 'browser_tabs') return { label: '管理浏览器标签页' };
    if (action === 'browser_wait_for') return { label: '等待网页加载' };
    if (action === 'browser_select_option') return { label: '选择下拉选项' };
    if (action === 'browser_hover') return { label: '悬停网页元素' };
    if (action === 'browser_drag') return { label: '拖拽网页元素' };
    if (action === 'browser_resize') return { label: '调整浏览器尺寸' };
    if (action === 'browser_handle_dialog') return { label: '处理网页弹窗' };
    if (action === 'browser_console_messages') return { label: '查看网页控制台' };
    if (action === 'browser_network_requests') return { label: '查看网络请求列表' };
    if (action === 'browser_network_request') return { label: '查看网络请求详情' };
    if (action === 'browser_close') return { label: '关闭浏览器' };
    if (action === 'browser_file_upload') return { label: '网页上传文件' };
    if (action === 'browser_drop') return { label: '拖入本地文件' };
    if (action === 'browser_evaluate') return { label: '执行网页脚本' };
    if (action === 'browser_run_code_unsafe') return { label: '运行浏览器脚本' };
    return { label: `浏览器操作 · ${action.replace(/^browser_/, '')}` };
  }

  // 其他通用外部 MCP 工具
  if (name.startsWith('mcp__')) {
    const parts = name.split('__');
    const server = parts[1] || 'mcp';
    const remote = parts.slice(2).join('__') || name;
    return { label: remote, detail: server };
  }

  return { label: name };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepRow({ step, isLast }: { step: ActivityStep; isLast: boolean }) {
  const [detailOpen, setDetailOpen] = useState(false);
  const { tool, thought } = step;
  const desc = describeToolStep(tool);
  const hasPayload = Object.keys(tool.args ?? {}).length > 0 || Boolean(tool.result);

  const metaText =
    tool.status === 'running'
      ? '执行中'
      : tool.status === 'awaiting_approval'
        ? '待审批'
        : tool.status === 'rejected'
          ? '已拒绝'
          : tool.durationMs !== undefined
            ? formatDuration(tool.durationMs)
            : tool.status === 'error'
              ? '异常'
              : '完成';

  return (
    <div className={`activity__item${isLast ? ' activity__item--last' : ''}`}>
      <div className="activity__rail" aria-hidden="true">
        <span className={`activity__dot activity__dot--${tool.status}`} />
        {!isLast && <span className="activity__line" />}
      </div>

      <div className="activity__item-main">
        {thought && <div className="activity__thought">{thought}</div>}

        <button
          type="button"
          disabled={!hasPayload}
          onClick={() => hasPayload && setDetailOpen((v) => !v)}
          className={`activity__step-btn${detailOpen ? ' is-open' : ''}`}
        >
          <span className="activity__step-left">
            <span className="activity__step-label">{desc.label}</span>
            {desc.detail && <span className="activity__step-detail">{desc.detail}</span>}
            {tool.status === 'error' && <span className="activity__step-badge activity__step-badge--error">未确认/重试</span>}
            {tool.status === 'awaiting_approval' && (
              <span className="activity__step-badge activity__step-badge--warn">待确认</span>
            )}
          </span>
          <span className="activity__step-right">
            <span className="activity__step-meta">{metaText}</span>
            {hasPayload && (
              <ChevronRight size={12} className={`activity__step-chevron${detailOpen ? ' is-open' : ''}`} />
            )}
          </span>
        </button>

        {detailOpen && hasPayload && (
          <div className="activity__payload">
            <div className="activity__payload-tool">
              <code>{tool.name}</code>
              <span>{tool.riskTier}</span>
            </div>
            {Object.keys(tool.args ?? {}).length > 0 && (
              <pre>{JSON.stringify(tool.args, null, 2)}</pre>
            )}
            {tool.result && <pre>{tool.result}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}

interface ToolActivityGroupProps {
  steps: ActivityStep[];
  isTurnRunning: boolean;
  hasFinalReply?: boolean;
}

export function ToolActivityGroup({
  steps,
  isTurnRunning,
  hasFinalReply = true,
}: ToolActivityGroupProps) {
  const [expanded, setExpanded] = useState(false);
  if (steps.length === 0) return null;

  const runningStep = [...steps].reverse().find((s) => s.tool.status === 'running');
  const awaitingStep = [...steps].reverse().find((s) => s.tool.status === 'awaiting_approval');
  const errorCount = steps.filter((s) => s.tool.status === 'error').length;
  const successCount = steps.filter((s) => s.tool.status === 'success').length;
  const totalMs = steps.reduce((sum, s) => sum + (s.tool.durationMs ?? 0), 0);

  const active = Boolean(runningStep) || isTurnRunning;

  let summaryText = '';
  let tone: 'running' | 'warn' | 'error' | 'done' = 'done';

  if (awaitingStep) {
    const desc = describeToolStep(awaitingStep.tool);
    summaryText = `等待你确认：${desc.label}${desc.detail ? `（${desc.detail}）` : ''}`;
    tone = 'warn';
  } else if (runningStep) {
    const desc = describeToolStep(runningStep.tool);
    summaryText = `正在${desc.label}${desc.detail ? ` · ${desc.detail}` : ''}`;
    if (steps.length > 1) summaryText += `（第 ${steps.length} 步）`;
    tone = 'running';
  } else if (isTurnRunning) {
    const lastDesc = describeToolStep(steps[steps.length - 1].tool);
    summaryText = `已执行 ${steps.length} 步（最近：${lastDesc.label}）· 继续思考中`;
    tone = 'running';
  } else if (!hasFinalReply) {
    summaryText =
      errorCount > 0
        ? `已执行 ${steps.length} 步操作（含 ${errorCount} 次重试，未生成收尾回复）`
        : `已执行 ${steps.length} 步操作（未生成收尾回复）`;
    tone = 'warn';
  } else if (steps.length === 1) {
    const only = steps[0].tool;
    const desc = describeToolStep(only);
    if (only.status === 'error') {
      summaryText = `${desc.label}未成功${desc.detail ? `（${desc.detail}）` : ''}`;
      tone = 'error';
    } else if (only.status === 'rejected') {
      summaryText = `已取消：${desc.label}`;
      tone = 'warn';
    } else {
      summaryText = `已${desc.label}${desc.detail ? ` · ${desc.detail}` : ''}`;
      tone = 'done';
    }
  } else {
    if (errorCount > 0 && successCount === 0) {
      summaryText = `尝试了 ${steps.length} 步操作（均未成功）`;
      tone = 'error';
    } else if (errorCount > 0) {
      summaryText = `已完成 ${steps.length} 步操作（含 ${errorCount} 次重试）`;
      tone = 'done';
    } else {
      summaryText = `已完成 ${steps.length} 步操作`;
      tone = 'done';
    }
  }

  return (
    <div className={`activity activity--${tone}${expanded ? ' is-expanded' : ''}`}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="activity__trigger"
        aria-expanded={expanded}
      >
        <span className="activity__trigger-icon" aria-hidden="true">
          {tone === 'running' ? (
            <Loader2 size={13} className="activity__spin" />
          ) : tone === 'warn' ? (
            <ShieldAlert size={13} />
          ) : tone === 'error' ? (
            <CircleAlert size={13} />
          ) : (
            <Check size={13} strokeWidth={2.3} />
          )}
        </span>
        <span className={`activity__trigger-text${active ? ' activity__trigger-text--live' : ''}`}>
          {summaryText}
        </span>
        {!active && totalMs > 0 && (
          <span className="activity__trigger-time">· {formatDuration(totalMs)}</span>
        )}
        <ChevronRight size={13} className={`activity__chevron${expanded ? ' is-open' : ''}`} />
      </button>

      <div className={`activity__drawer-wrap${expanded ? ' is-open' : ''}`} aria-hidden={!expanded}>
        <div className="activity__drawer-clip">
          <div className="activity__drawer">
            {steps.map((step, i) => (
              <StepRow key={`${step.tool.id}-${i}`} step={step} isLast={i === steps.length - 1} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
