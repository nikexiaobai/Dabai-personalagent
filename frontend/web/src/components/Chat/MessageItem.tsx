import { useState } from 'react';
import type { DabaiAvatarOption } from '../../hooks/useAvatar';
import type { UiMessage } from '../../types/agent';
import { CheckIcon, CopyIcon, FileTextIcon, RefreshIcon } from '../icons/Icons';
import { AgentTrace } from './AgentTrace';
import { MarkdownRenderer } from './MarkdownRenderer';
import styles from './MessageItem.module.css';

interface MessageItemProps {
  message: UiMessage;
  avatar: DabaiAvatarOption;
  avatarIndex: number;
  totalAvatars: number;
  isLastAssistant: boolean;
  isGlobalStreaming: boolean;
  onCycleAvatar: () => void;
  onRespondConfirm: (id: string, approved: boolean) => void;
  onRegenerate: () => void;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function MessageItem({
  message,
  avatar,
  avatarIndex,
  totalAvatars,
  isLastAssistant,
  isGlobalStreaming,
  onCycleAvatar,
  onRespondConfirm,
  onRegenerate,
}: MessageItemProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!message.content) return;
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (message.role === 'user') {
    return (
      <article className={styles.userRow} aria-label="你的消息">
        <div className={styles.userBubble}>
          {message.attachments && message.attachments.length > 0 && (
            <div className={styles.attachmentList}>
              {message.attachments.map((att) => (
                <div key={att.id} className={styles.attachmentItem}>
                  {att.kind === 'image' && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className={styles.attachmentThumb}
                    />
                  ) : (
                    <FileTextIcon size={15} />
                  )}
                  <span className={styles.attachmentName}>{att.name}</span>
                </div>
              ))}
            </div>
          )}
          <div className={styles.userText}>{message.content}</div>
        </div>
      </article>
    );
  }

  const hasPendingConfirm = Boolean(
    message.toolRuns?.some((run) => run.status === 'waiting_confirm'),
  );

  return (
    <article className={styles.assistantRow} aria-label="Dabai 回复">
      <div className={styles.avatarWrap}>
        <button
          type="button"
          className={styles.avatarBtn}
          onClick={onCycleAvatar}
          title={`点击切换大白头像 · 当前：${avatar.label} (${avatarIndex + 1}/${totalAvatars})`}
          aria-label={`切换大白头像，当前为${avatar.label}（第 ${avatarIndex + 1} 张，共 ${totalAvatars} 张）`}
        >
          <img
            src={avatar.src}
            alt={`Dabai · ${avatar.label}`}
            className={styles.avatar}
            style={{ objectPosition: avatar.objectPosition }}
            width={34}
            height={34}
          />
        </button>
      </div>

      <div className={styles.assistantBody}>
        <div className={styles.assistantMetaHeader}>
          <span className={styles.assistantName}>Dabai</span>
          <span className={`${styles.timestamp} tabular`}>
            {formatClock(message.createdAt)}
          </span>
        </div>

        <AgentTrace
          thinking={message.thinking}
          toolRuns={message.toolRuns}
          isStreaming={message.isStreaming}
          onRespondConfirm={onRespondConfirm}
        />

        {message.content && (
          <div className={styles.markdownBody}>
            <MarkdownRenderer content={message.content} />
            {message.isStreaming && !hasPendingConfirm && (
              <span className={styles.cursor} aria-hidden="true" />
            )}
          </div>
        )}

        {message.isStreaming &&
          !message.content &&
          !hasPendingConfirm &&
          !message.thinking &&
          (!message.toolRuns || message.toolRuns.length === 0) && (
            <div className={styles.pendingHint}>正在组织思路...</div>
          )}

        {message.errorMessage && (
          <div className={styles.errorBanner} role="alert">
            {message.errorMessage}
          </div>
        )}

        {!message.isStreaming && (
          <div className={styles.footerBar}>
            <div className={styles.footerActions}>
              {message.content && (
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => void handleCopy()}
                >
                  {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
              )}
              {isLastAssistant && (
                <button
                  type="button"
                  className={styles.actionBtn}
                  disabled={isGlobalStreaming}
                  onClick={onRegenerate}
                >
                  <RefreshIcon size={14} />
                  <span>重新生成</span>
                </button>
              )}
            </div>
            {typeof message.steps === 'number' && message.steps > 0 && (
              <span className={`${styles.stepCount} tabular`}>
                共 {message.steps} 步完成
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
