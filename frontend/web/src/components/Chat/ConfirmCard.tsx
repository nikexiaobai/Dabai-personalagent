import { useEffect, useState } from 'react';
import type { ConfirmRequestState } from '../../types/agent';
import { GlassButton } from '../Glass/GlassPrimitives';
import { CheckIcon, FileTextIcon, TerminalIcon, XIcon } from '../icons/Icons';
import styles from './ConfirmCard.module.css';

interface ConfirmCardProps {
  confirm: ConfirmRequestState;
  onRespond: (id: string, approved: boolean) => void;
}

export function ConfirmCard({ confirm, onRespond }: ConfirmCardProps) {
  const [remainingSec, setRemainingSec] = useState(() =>
    Math.max(0, Math.ceil((confirm.requestedAt + confirm.timeoutMs - Date.now()) / 1000)),
  );

  useEffect(() => {
    if (confirm.decision) return;
    const interval = window.setInterval(() => {
      const next = Math.max(
        0,
        Math.ceil((confirm.requestedAt + confirm.timeoutMs - Date.now()) / 1000),
      );
      setRemainingSec(next);
      if (next <= 0) {
        window.clearInterval(interval);
      }
    }, 500);

    return () => window.clearInterval(interval);
  }, [confirm.decision, confirm.requestedAt, confirm.timeoutMs]);

  const isBash = confirm.tool === 'run_bash';
  const title = isBash ? '执行终端命令' : '写入文件';
  const commandText =
    typeof confirm.args.command === 'string' ? confirm.args.command : '';
  const cwdText = typeof confirm.args.cwd === 'string' ? confirm.args.cwd : '';
  const pathText = typeof confirm.args.path === 'string' ? confirm.args.path : '';
  const contentText =
    typeof confirm.args.content === 'string' ? confirm.args.content : '';

  const previewLines = contentText.split('\n');
  const previewTruncated =
    previewLines.length > 8
      ? `${previewLines.slice(-8).join('\n')}\n...（共 ${previewLines.length} 行）`
      : contentText;

  const isResolved = Boolean(confirm.decision);

  return (
    <div
      className={`${styles.card} ${
        confirm.decision === 'approved'
          ? styles.cardApproved
          : confirm.decision === 'rejected' || confirm.decision === 'timeout'
            ? styles.cardRejected
            : ''
      }`}
      role="region"
      aria-label={title}
    >
      <div className={styles.header}>
        <div className={styles.titleRow}>
          <span className={styles.icon}>
            {isBash ? <TerminalIcon size={15} /> : <FileTextIcon size={15} />}
          </span>
          <span className={styles.title}>{title}</span>
        </div>

        <span className={`${styles.countdown} tabular`}>
          {confirm.decision === 'approved' && '已允许'}
          {confirm.decision === 'rejected' && '已拒绝'}
          {confirm.decision === 'timeout' && '已超时'}
          {!confirm.decision && `${remainingSec}s`}
        </span>
      </div>

      <div className={styles.payload}>
        {isBash ? (
          <>
            {cwdText && (
              <div className={styles.metaLine}>
                <span className={styles.metaLabel}>目录</span>
                <code className={styles.monoInline}>{cwdText}</code>
              </div>
            )}
            <pre className={styles.codePreview}>$ {commandText}</pre>
          </>
        ) : (
          <>
            <div className={styles.metaLine}>
              <span className={styles.metaLabel}>路径</span>
              <code className={styles.monoInline}>{pathText}</code>
            </div>
            {previewTruncated && (
              <pre className={styles.codePreview}>{previewTruncated}</pre>
            )}
          </>
        )}
      </div>

      {!isResolved && (
        <div className={styles.footer}>
          <GlassButton
            variant="lens"
            size="sm"
            disabled={confirm.submitting || remainingSec === 0}
            onClick={() => onRespond(confirm.id, false)}
          >
            <XIcon size={14} />
            <span>拒绝</span>
          </GlassButton>
          <GlassButton
            variant="primary"
            size="sm"
            disabled={confirm.submitting || remainingSec === 0}
            onClick={() => onRespond(confirm.id, true)}
          >
            <CheckIcon size={14} />
            <span>允许</span>
          </GlassButton>
        </div>
      )}
    </div>
  );
}
