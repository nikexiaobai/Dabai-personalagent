import { useState, type FormEvent } from 'react';
import type { AttachmentItem, SkillSummary } from '../../types/agent';
import { GlassButton, GlassSegmented } from '../Glass/GlassPrimitives';
import { CheckIcon, ChevronRightIcon, PlusIcon } from '../icons/Icons';
import { MarkdownRenderer } from '../Chat/MarkdownRenderer';
import styles from './KnowledgeView.module.css';

type MemoryViewMode = 'split' | 'edit' | 'preview';

const MEMORY_VIEW_OPTIONS: Array<{ value: MemoryViewMode; label: string }> = [
  { value: 'edit', label: '编辑' },
  { value: 'split', label: '分屏' },
  { value: 'preview', label: '预览' },
];

interface KnowledgeViewProps {
  section: 'memory' | 'skills';
  memoryContent: string;
  savedContent: string;
  isDirty: boolean;
  saving: boolean;
  lastSavedAt: string | null;
  error: string | null;
  skills: SkillSummary[];
  onMemoryChange: (value: string) => void;
  onSaveMemory: (value: string) => Promise<boolean>;
  onQuoteToChat: (text?: string, attachments?: AttachmentItem[]) => void;
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function KnowledgeView({
  section,
  memoryContent,
  savedContent,
  isDirty,
  saving,
  lastSavedAt,
  error,
  skills,
  onMemoryChange,
  onSaveMemory,
  onQuoteToChat,
}: KnowledgeViewProps) {
  const [memoryMode, setMemoryMode] = useState<MemoryViewMode>('split');
  const [quickMemoryText, setQuickMemoryText] = useState('');
  const [justSaved, setJustSaved] = useState(false);
  const [expandedSkill, setExpandedSkill] = useState<string | null>(
    skills[0]?.name ?? null,
  );

  const handleSaveMemory = async () => {
    const ok = await onSaveMemory(memoryContent);
    if (ok) {
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 1800);
    }
  };

  const handleQuickAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = quickMemoryText.trim();
    if (!cleaned) return;
    const next = `${memoryContent.trimEnd()}\n- ${cleaned}\n`;
    onMemoryChange(next);
    setQuickMemoryText('');
    const ok = await onSaveMemory(next);
    if (ok) {
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 1800);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.headerBand}>
        <h1 className={styles.pageTitle}>
          {section === 'memory' ? '记忆' : '技能'}
        </h1>
      </div>

      {error && (
        <div className={styles.errorBanner} role="alert">
          {error}
        </div>
      )}

      {section === 'memory' && (
        <section className={styles.memorySection} aria-label="长期记忆编辑器">
          <form className={styles.quickAddForm} onSubmit={(e) => void handleQuickAddMemory(e)}>
            <input
              type="text"
              className={styles.quickAddInput}
              placeholder="追加一条长期记忆..."
              value={quickMemoryText}
              onChange={(e) => setQuickMemoryText(e.target.value)}
            />
            <GlassButton
              type="submit"
              variant="lens"
              size="md"
              disabled={!quickMemoryText.trim() || saving}
            >
              <PlusIcon size={15} />
              <span>添加</span>
            </GlassButton>
          </form>

          <div className={styles.editorToolbar}>
            <div className={styles.toolbarLeft}>
              <code className={styles.filePath}>MEMORY.md</code>
              <span className={`${styles.syncMeta} tabular`}>
                {justSaved
                  ? '已保存'
                  : isDirty
                    ? '未保存'
                    : lastSavedAt
                      ? `${formatShortDate(lastSavedAt)} 已保存`
                      : `${memoryContent.length} 字`}
              </span>
            </div>

            <div className={styles.toolbarRight}>
              <GlassSegmented
                options={MEMORY_VIEW_OPTIONS}
                value={memoryMode}
                onChange={setMemoryMode}
                ariaLabel="编辑器视图"
                size="sm"
              />

              {isDirty && (
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={() => onMemoryChange(savedContent)}
                >
                  撤销
                </GlassButton>
              )}

              <GlassButton
                variant="primary"
                size="sm"
                disabled={!isDirty || saving}
                onClick={() => void handleSaveMemory()}
              >
                {justSaved && <CheckIcon size={15} />}
                <span>{saving ? '保存中...' : '保存'}</span>
              </GlassButton>
            </div>
          </div>

          <div
            className={`${styles.memoryWorkbench} ${
              memoryMode === 'split' ? styles.memorySplit : ''
            }`}
          >
            {memoryMode !== 'preview' && (
              <textarea
                className={styles.memoryTextarea}
                value={memoryContent}
                onChange={(e) => onMemoryChange(e.target.value)}
                spellCheck={false}
                aria-label="长期记忆 Markdown 文本"
              />
            )}
            {memoryMode !== 'edit' && (
              <div className={styles.memoryPreview}>
                <MarkdownRenderer content={memoryContent} />
              </div>
            )}
          </div>
        </section>
      )}

      {section === 'skills' && (
        <section className={styles.skillsSection} aria-label="技能目录">
          <div className={styles.skillsList}>
            {skills.map((skill) => {
              const isOpen = expandedSkill === skill.name;

              return (
                <div
                  key={skill.name}
                  className={`${styles.skillItem} ${
                    isOpen ? styles.skillItemOpen : ''
                  }`}
                >
                  <div className={styles.skillHeaderRow}>
                    <button
                      type="button"
                      className={styles.skillExpandTrigger}
                      onClick={() =>
                        setExpandedSkill(isOpen ? null : skill.name)
                      }
                      aria-expanded={isOpen}
                    >
                      <span
                        className={`${styles.chevronBadge} ${
                          isOpen ? styles.chevronOpen : ''
                        }`}
                      >
                        <ChevronRightIcon size={14} />
                      </span>
                      <div className={styles.skillInfo}>
                        <div className={styles.skillTitleLine}>
                          <code className={styles.skillName}>{skill.name}</code>
                        </div>
                        <p className={styles.skillDesc}>{skill.description}</p>
                      </div>
                    </button>

                    <div className={styles.skillControls}>
                      <GlassButton
                        variant="lens"
                        size="sm"
                        onClick={() =>
                          onQuoteToChat(
                            skill.name === 'daily-brief'
                              ? '/brief 整理今天的待办与优先事项'
                              : `使用 ${skill.name} 处理当前任务：`,
                          )
                        }
                      >
                        使用
                      </GlassButton>
                    </div>
                  </div>

                  <div className={`${styles.fold} ${isOpen ? styles.foldOpen : ''}`}>
                    <div className={styles.foldInner}>
                      <div className={styles.skillBody}>
                        <pre className={styles.skillCode}>
                          {skill.content ?? `${skill.path}\n${skill.description}`}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
