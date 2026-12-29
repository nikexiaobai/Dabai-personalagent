import { useState } from 'react';
import { GlassButton, GlassSegmented } from '../Glass/GlassPrimitives';
import { CheckIcon, XIcon } from '../icons/Icons';
import { MarkdownRenderer } from '../Chat/MarkdownRenderer';
import styles from './MemoryDrawer.module.css';

interface MemoryDrawerProps {
  open: boolean;
  content: string;
  savedContent: string;
  isDirty: boolean;
  saving: boolean;
  lastSavedAt: string | null;
  error: string | null;
  onChange: (value: string) => void;
  onSave: (value: string) => Promise<boolean>;
  onClose: () => void;
  onOpenFullKnowledge: () => void;
}

const MODE_OPTIONS: Array<{ value: 'edit' | 'preview'; label: string }> = [
  { value: 'edit', label: '编辑' },
  { value: 'preview', label: '预览' },
];

export function MemoryDrawer({
  open,
  content,
  savedContent,
  isDirty,
  saving,
  lastSavedAt,
  error,
  onChange,
  onSave,
  onClose,
  onOpenFullKnowledge,
}: MemoryDrawerProps) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [justSaved, setJustSaved] = useState(false);

  if (!open) return null;

  const handleSave = async () => {
    const ok = await onSave(content);
    if (ok) {
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 1800);
    }
  };

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="MEMORY.md">
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />
      <aside className={styles.drawer}>
        <div className={styles.header}>
          <h2 className={styles.title}>MEMORY.md</h2>
          <GlassButton
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="关闭抽屉"
          >
            <XIcon size={18} />
          </GlassButton>
        </div>

        <div className={styles.toolbar}>
          <GlassSegmented
            options={MODE_OPTIONS}
            value={mode}
            onChange={setMode}
            ariaLabel="记忆视图"
            size="sm"
            roleMode="tablist"
          />

          <GlassButton
            variant="ghost"
            size="sm"
            className={styles.fullLink}
            onClick={() => {
              onClose();
              onOpenFullKnowledge();
            }}
          >
            记忆
          </GlassButton>
        </div>

        {error && (
          <div className={styles.errorBanner} role="alert">
            {error}
          </div>
        )}

        <div className={styles.body}>
          {mode === 'edit' ? (
            <textarea
              className={styles.editor}
              value={content}
              onChange={(e) => onChange(e.target.value)}
              spellCheck={false}
              aria-label="MEMORY.md 内容编辑器"
            />
          ) : (
            <div className={styles.previewPane}>
              <MarkdownRenderer content={content} />
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <span className={`${styles.saveState} tabular`}>
            {justSaved
              ? '已保存'
              : isDirty
                ? '未保存'
                : lastSavedAt
                  ? `${new Date(lastSavedAt).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    })} 已保存`
                  : '已同步'}
          </span>

          <div className={styles.footerActions}>
            {isDirty && (
              <GlassButton
                variant="lens"
                size="sm"
                onClick={() => onChange(savedContent)}
              >
                撤销
              </GlassButton>
            )}
            <GlassButton
              variant="primary"
              size="sm"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
            >
              {justSaved && <CheckIcon size={15} />}
              <span>{saving ? '保存中...' : '保存'}</span>
            </GlassButton>
          </div>
        </div>
      </aside>
    </div>
  );
}
