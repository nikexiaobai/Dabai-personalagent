import { useEffect, useRef } from 'react';
import type { DabaiAvatarOption } from '../../hooks/useAvatar';
import type { AttachmentItem, ChatLayoutMode, UiMessage } from '../../types/agent';
import { ChevronRightIcon } from '../icons/Icons';
import { Composer } from './Composer';
import { MessageItem } from './MessageItem';
import styles from './ChatPanel.module.css';

interface StarterPrompt {
  title: string;
  prompt: string;
}

const STARTER_PROMPTS: StarterPrompt[] = [
  {
    title: '整理今天的待办与优先事项',
    prompt: '/brief 整理今天的重点待办与优先事项',
  },
  {
    title: '记住我偏好先给结论再展开细节',
    prompt: '/memory 回复技术问题时先给结论，再补充关键细节',
  },
  {
    title: '检查当前工作区的构建状态',
    prompt: '/bash npm run typecheck && npm run build',
  },
  {
    title: '总结项目文档里的核心要点',
    prompt: '/read 读取文档并提炼核心要点',
  },
];

interface ChatPanelProps {
  messages: UiMessage[];
  isStreaming: boolean;
  pendingDraft: {
    text?: string;
    attachments?: AttachmentItem[];
    nonce: number;
  } | null;
  avatar: DabaiAvatarOption;
  avatarIndex: number;
  totalAvatars: number;
  layoutMode: ChatLayoutMode;
  onCycleAvatar: () => void;
  onClearDraft: () => void;
  onSend: (text: string, attachments: AttachmentItem[]) => void;
  onStop: () => void;
  onRespondConfirm: (id: string, approved: boolean) => void;
  onRegenerate: () => void;
}

export function ChatPanel({
  messages,
  isStreaming,
  pendingDraft,
  avatar,
  avatarIndex,
  totalAvatars,
  layoutMode,
  onCycleAvatar,
  onClearDraft,
  onSend,
  onStop,
  onRespondConfirm,
  onRegenerate,
}: ChatPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const lastAssistantId = [...messages]
    .reverse()
    .find((item) => item.role === 'assistant')?.id;

  return (
    <div
      className={`${styles.panel} ${
        layoutMode === 'wide'
          ? styles.panelWide
          : layoutMode === 'fill'
            ? styles.panelFill
            : ''
      }`}
    >
      <div
        ref={scrollRef}
        className={styles.scrollArea}
        onScroll={handleScroll}
      >
        {messages.length === 0 ? (
          <section className={styles.welcome}>
            <button
              type="button"
              className={styles.welcomeAvatarBtn}
              onClick={onCycleAvatar}
              title={`Dabai · ${avatar.label} (${avatarIndex + 1}/${totalAvatars})`}
              aria-label={`切换头像 (${avatarIndex + 1}/${totalAvatars})`}
            >
              <img
                src={avatar.src}
                alt="Dabai"
                className={styles.welcomeAvatar}
                style={{ objectPosition: avatar.objectPosition }}
                width={64}
                height={64}
              />
            </button>
            <h1 className={styles.welcomeTitle}>有什么可以帮你？</h1>

            <div className={styles.starterList}>
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  className={styles.starterRow}
                  onClick={() => onSend(item.prompt, [])}
                >
                  <span className={styles.starterTitle}>{item.title}</span>
                  <span className={styles.starterArrow}>
                    <ChevronRightIcon size={16} />
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <div className={styles.messageList}>
            {messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                avatar={avatar}
                avatarIndex={avatarIndex}
                totalAvatars={totalAvatars}
                isLastAssistant={message.id === lastAssistantId}
                isGlobalStreaming={isStreaming}
                onCycleAvatar={onCycleAvatar}
                onRespondConfirm={onRespondConfirm}
                onRegenerate={onRegenerate}
              />
            ))}
          </div>
        )}
      </div>

      <Composer
        isStreaming={isStreaming}
        pendingDraft={pendingDraft}
        onClearDraft={onClearDraft}
        onSend={onSend}
        onStop={onStop}
      />
    </div>
  );
}
