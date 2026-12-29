import { useState } from 'react';
import type { ThinkingTrace, ToolRunRecord } from '../../types/agent';
import {
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  EditIcon,
  FileTextIcon,
  GlobeIcon,
  TerminalIcon,
  XIcon,
} from '../icons/Icons';
import { ConfirmCard } from './ConfirmCard';
import styles from './AgentTrace.module.css';

interface AgentTraceProps {
  thinking?: ThinkingTrace;
  toolRuns?: ToolRunRecord[];
  isStreaming?: boolean;
  onRespondConfirm: (id: string, approved: boolean) => void;
}

function formatDuration(startedAt: number, finishedAt?: number): string {
  if (!finishedAt) return '';
  const ms = Math.max(100, finishedAt - startedAt);
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function getToolDisplay(run: ToolRunRecord): { label: string; target: string } {
  const path = typeof run.args.path === 'string' ? run.args.path : '';
  const url = typeof run.args.url === 'string' ? run.args.url : '';
  const cmd = typeof run.args.command === 'string' ? run.args.command : '';

  switch (run.tool) {
    case 'read_file':
      return { label: '读取文件', target: path || '工作区文件' };
    case 'write_file':
      return { label: '写入文件', target: path || '目标文件' };
    case 'run_bash':
      return { label: '执行命令', target: cmd || 'shell command' };
    case 'web_fetch':
      return { label: '抓取网页', target: url || '外部链接' };
    default:
      return { label: `调用工具 ${run.tool}`, target: '' };
  }
}

function ToolIcon({ tool }: { tool: string }) {
  switch (tool) {
    case 'read_file':
      return <FileTextIcon size={15} />;
    case 'write_file':
      return <EditIcon size={15} />;
    case 'run_bash':
      return <TerminalIcon size={15} />;
    case 'web_fetch':
      return <GlobeIcon size={15} />;
    default:
      return <TerminalIcon size={15} />;
  }
}

function ToolRunRow({
  run,
  onRespondConfirm,
}: {
  run: ToolRunRecord;
  onRespondConfirm: (id: string, approved: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { label, target } = getToolDisplay(run);
  const duration = formatDuration(run.startedAt, run.finishedAt);

  const statusText =
    run.status === 'running'
      ? '执行中...'
      : run.status === 'waiting_confirm'
        ? '等待确认'
        : run.status === 'success'
          ? '已完成'
          : run.status === 'rejected'
            ? '已拒绝'
            : '失败';

  return (
    <div className={`${styles.toolRow} ${expanded ? styles.entryExpanded : ''}`}>
      <button
        type="button"
        className={styles.toolTrigger}
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className={`${styles.chevronBadge} ${expanded ? styles.chevronOpen : ''}`}>
          <ChevronRightIcon size={13} />
        </span>
        <span className={styles.toolIcon}>
          <ToolIcon tool={run.tool} />
        </span>
        <span className={styles.toolLabel}>{label}</span>
        {target && <code className={styles.toolTarget}>{target}</code>}

        <span className={styles.toolRight}>
          {duration && <span className={`${styles.duration} tabular`}>{duration}</span>}
          <span
            className={`${styles.statusText} ${
              run.status === 'success'
                ? styles.statusSuccess
                : run.status === 'waiting_confirm'
                  ? styles.statusWarning
                  : run.status === 'rejected' || run.status === 'error'
                    ? styles.statusDanger
                    : styles.statusRunning
            }`}
          >
            {run.status === 'success' && <CheckIcon size={13} />}
            {(run.status === 'rejected' || run.status === 'error') && <XIcon size={13} />}
            <span>{statusText}</span>
          </span>
        </span>
      </button>

      <div className={`${styles.fold} ${expanded ? styles.foldOpen : ''}`}>
        <div className={styles.foldInner}>
          <div className={styles.toolDetail}>
            <div className={styles.detailSection}>
              <div className={styles.detailTitle}>参数</div>
              <pre className={styles.detailPre}>{JSON.stringify(run.args, null, 2)}</pre>
            </div>
            {run.output && (
              <div className={styles.detailSection}>
                <div className={styles.detailTitle}>输出</div>
                <pre className={styles.detailPre}>{run.output}</pre>
              </div>
            )}
          </div>
        </div>
      </div>

      {run.confirm && (
        <ConfirmCard confirm={run.confirm} onRespond={onRespondConfirm} />
      )}
    </div>
  );
}

export function AgentTrace({
  thinking,
  toolRuns = [],
  isStreaming = false,
  onRespondConfirm,
}: AgentTraceProps) {
  const [thinkingOpen, setThinkingOpen] = useState(false);

  const hasThinking = Boolean(thinking && thinking.lines.length > 0);
  const hasTools = toolRuns.length > 0;

  if (!hasThinking && !hasTools) {
    return null;
  }

  const totalSteps = (hasThinking ? 1 : 0) + toolRuns.length;
  const completedTools = toolRuns.filter(
    (r) => r.status === 'success' || r.status === 'rejected' || r.status === 'error',
  ).length;
  const completedSteps = (hasThinking && !thinking?.isStreaming ? 1 : 0) + completedTools;
  const showThinkingBody = thinkingOpen || Boolean(thinking?.isStreaming);

  return (
    <div className={styles.traceContainer}>
      {isStreaming && totalSteps > 0 && (
        <div className={styles.progressBar}>
          <span className={styles.progressText}>
            执行进度{' '}
            <span className="tabular">
              {completedSteps}/{totalSteps}
            </span>
          </span>
          <div className={styles.progressTrack} aria-hidden="true">
            <div
              className={styles.progressFill}
              style={{
                width: `${Math.max(18, Math.round((completedSteps / Math.max(1, totalSteps)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {hasThinking && thinking && (
        <div className={`${styles.thinkingBlock} ${showThinkingBody ? styles.entryExpanded : ''}`}>
          <button
            type="button"
            className={styles.thinkingTrigger}
            onClick={() => setThinkingOpen((v) => !v)}
            aria-expanded={showThinkingBody}
          >
            <span
              className={`${styles.chevronBadge} ${showThinkingBody ? styles.chevronOpen : ''}`}
            >
              <ChevronRightIcon size={13} />
            </span>
            <span className={styles.thinkingIcon}>
              <BrainIcon size={15} />
            </span>
            <span className={styles.thinkingLabel}>
              {thinking.isStreaming
                ? '思考中...'
                : `思考过程 · ${thinking.lines.length} 步`}
            </span>
            {thinking.finishedAt && (
              <span className={`${styles.duration} tabular`}>
                {formatDuration(thinking.startedAt, thinking.finishedAt)}
              </span>
            )}
          </button>

          <div className={`${styles.fold} ${showThinkingBody ? styles.foldOpen : ''}`}>
            <div className={styles.foldInner}>
              <div className={styles.thinkingBody}>
                {thinking.lines.map((line, index) => (
                  <p key={`th-${index}`} className={styles.thinkingLine}>
                    {line}
                  </p>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {hasTools && (
        <div className={styles.toolsList}>
          {toolRuns.map((run) => (
            <ToolRunRow
              key={run.callId}
              run={run}
              onRespondConfirm={onRespondConfirm}
            />
          ))}
        </div>
      )}
    </div>
  );
}
