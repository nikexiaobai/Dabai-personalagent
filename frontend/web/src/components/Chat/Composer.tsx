import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import type { AttachmentItem, SlashCommand } from '../../types/agent';
import { GlassButton } from '../Glass/GlassPrimitives';
import {
  FileTextIcon,
  PaperclipIcon,
  SendIcon,
  SlashIcon,
  StopIcon,
  XIcon,
} from '../icons/Icons';
import styles from './Composer.module.css';

const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'brief',
    command: '/brief',
    title: '今日简报',
    description: '整理今日待办与重点事项',
    template: '/brief 整理今天的重点待办',
  },
  {
    id: 'memory',
    command: '/memory',
    title: '记录记忆',
    description: '写入 MEMORY.md',
    template: '/memory ',
  },
  {
    id: 'bash',
    command: '/bash',
    title: '运行命令',
    description: '在工作区执行终端命令',
    template: '/bash npm run typecheck && npm run build',
  },
  {
    id: 'read',
    command: '/read',
    title: '读取文件',
    description: '查阅工作区文件并总结',
    template: '/read docs/SPEC.md',
  },
  {
    id: 'web',
    command: '/web',
    title: '抓取网页',
    description: '读取链接正文并提炼要点',
    template: '/web ',
  },
];

interface ComposerProps {
  isStreaming: boolean;
  pendingDraft: {
    text?: string;
    attachments?: AttachmentItem[];
    nonce: number;
  } | null;
  onClearDraft: () => void;
  onSend: (text: string, attachments: AttachmentItem[]) => void;
  onStop: () => void;
}

function readFileAsAttachment(file: File): Promise<AttachmentItem> {
  return new Promise((resolve) => {
    const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (file.type.startsWith('image/')) {
      const previewUrl = URL.createObjectURL(file);
      resolve({
        id,
        name: file.name,
        size: file.size,
        kind: 'image',
        previewUrl,
      });
      return;
    }

    const isTextLike =
      file.type.startsWith('text/') ||
      /\.(md|txt|json|ts|tsx|js|jsx|css|html|yml|yaml|csv|py|sh)$/i.test(file.name);

    if (isTextLike && file.size <= 250 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        resolve({
          id,
          name: file.name,
          size: file.size,
          kind: 'text',
          previewText: typeof reader.result === 'string' ? reader.result : '',
        });
      };
      reader.onerror = () => {
        resolve({ id, name: file.name, size: file.size, kind: 'file' });
      };
      reader.readAsText(file);
      return;
    }

    resolve({ id, name: file.name, size: file.size, kind: 'file' });
  });
}

export function Composer({
  isStreaming,
  pendingDraft,
  onClearDraft,
  onSend,
  onStop,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [slashOpen, setSlashOpen] = useState(false);
  const [selectedSlashIndex, setSelectedSlashIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!pendingDraft) return;
    if (pendingDraft.text) {
      setText(pendingDraft.text);
    }
    if (pendingDraft.attachments && pendingDraft.attachments.length > 0) {
      setAttachments((prev) => [...prev, ...pendingDraft.attachments!]);
    }
    onClearDraft();
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [pendingDraft, onClearDraft]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const slashQuery = text.startsWith('/') ? text.slice(1).split(/\s+/)[0].toLowerCase() : '';
  const filteredCommands = SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.command.slice(1).startsWith(slashQuery) ||
      cmd.title.toLowerCase().includes(slashQuery),
  );
  const showPalette =
    (slashOpen || (text.startsWith('/') && !text.includes(' '))) &&
    filteredCommands.length > 0;

  const applyCommand = (cmd: SlashCommand) => {
    setText(cmd.template);
    setSlashOpen(false);
    setSelectedSlashIndex(0);
    textareaRef.current?.focus();
  };

  const handleSubmit = () => {
    if (isStreaming) return;
    if (!text.trim() && attachments.length === 0) return;
    onSend(text, attachments);
    setText('');
    setAttachments([]);
    setSlashOpen(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (showPalette) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSlashIndex((prev) => (prev + 1) % filteredCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSlashIndex(
          (prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length,
        );
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const picked = filteredCommands[selectedSlashIndex] ?? filteredCommands[0];
        if (picked) applyCommand(picked);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashOpen(false);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const loaded = await Promise.all(Array.from(files).map(readFileAsAttachment));
    setAttachments((prev) => [...prev, ...loaded]);
    e.target.value = '';
    textareaRef.current?.focus();
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  const canSend = (text.trim().length > 0 || attachments.length > 0) && !isStreaming;

  return (
    <div className={styles.composerOuter}>
      <div className={styles.composerInner}>
        {showPalette && (
          <div className={styles.slashMenu} role="listbox" aria-label="快捷指令">
            {filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === selectedSlashIndex}
                className={`${styles.slashItem} ${
                  idx === selectedSlashIndex ? styles.slashItemActive : ''
                }`}
                onMouseEnter={() => setSelectedSlashIndex(idx)}
                onClick={() => applyCommand(cmd)}
              >
                <span className={styles.slashCmd}>{cmd.command}</span>
                <span className={styles.slashTitle}>{cmd.title}</span>
                <span className={styles.slashDesc}>{cmd.description}</span>
              </button>
            ))}
          </div>
        )}

        <div className={styles.box}>
          {attachments.length > 0 && (
            <div className={styles.attachmentsRow}>
              {attachments.map((att) => (
                <div key={att.id} className={styles.attChip}>
                  {att.kind === 'image' && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className={styles.attThumb}
                    />
                  ) : (
                    <FileTextIcon size={14} />
                  )}
                  <span className={styles.attName}>{att.name}</span>
                  <button
                    type="button"
                    className={styles.attRemove}
                    aria-label={`移除附件 ${att.name}`}
                    onClick={() => removeAttachment(att.id)}
                  >
                    <XIcon size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className={styles.textarea}
            rows={1}
            placeholder="给 Dabai 发消息..."
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSelectedSlashIndex(0);
              if (slashOpen && !e.target.value.startsWith('/')) {
                setSlashOpen(false);
              }
            }}
            onKeyDown={handleKeyDown}
          />

          <div className={styles.toolbar}>
            <div className={styles.leftTools}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className={styles.hiddenInput}
                onChange={(e) => void handleFileChange(e)}
              />
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                title="添加附件"
              >
                <PaperclipIcon size={15} />
                <span>附件</span>
              </GlassButton>
              <GlassButton
                variant="ghost"
                size="sm"
                active={showPalette}
                onClick={() => {
                  setSlashOpen((v) => !v);
                  textareaRef.current?.focus();
                }}
                title="快捷指令"
              >
                <SlashIcon size={14} />
                <span>指令</span>
              </GlassButton>
            </div>

            <div className={styles.rightTools}>
              {isStreaming ? (
                <GlassButton
                  variant="lens"
                  size="sm"
                  onClick={onStop}
                  aria-label="停止生成"
                >
                  <StopIcon size={14} />
                  <span>停止</span>
                </GlassButton>
              ) : (
                <GlassButton
                  variant="primary"
                  size="icon"
                  className={styles.sendFab}
                  disabled={!canSend}
                  onClick={handleSubmit}
                  aria-label="发送消息"
                >
                  <SendIcon size={16} />
                </GlassButton>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
