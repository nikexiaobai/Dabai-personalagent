import { useEffect, useRef, useState } from 'react';
import type { ActiveWorkspaceView, ChatLayoutMode } from '../../types/agent';
import { GlassButton } from '../Glass/GlassPrimitives';
import { BookIcon, PanelLeftIcon, SlidersIcon } from '../icons/Icons';
import styles from './TopBar.module.css';

const LAYOUT_OPTIONS: Array<{ value: ChatLayoutMode; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'wide', label: '放大' },
  { value: 'fill', label: '铺满' },
];

interface TopBarProps {
  activeView: ActiveWorkspaceView;
  sessionTitle: string;
  sidebarCollapsed: boolean;
  memoryDirty: boolean;
  chatLayout: ChatLayoutMode;
  onExpandSidebar: () => void;
  onOpenMemoryDrawer: () => void;
  onChangeChatLayout: (mode: ChatLayoutMode) => void;
}

export function TopBar({
  activeView,
  sessionTitle,
  sidebarCollapsed,
  memoryDirty,
  chatLayout,
  onExpandSidebar,
  onOpenMemoryDrawer,
  onChangeChatLayout,
}: TopBarProps) {
  const [layoutOpen, setLayoutOpen] = useState(false);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const activeLayoutIndex = Math.max(
    0,
    LAYOUT_OPTIONS.findIndex((opt) => opt.value === chatLayout),
  );
  const heading =
    activeView === 'memory'
      ? '记忆'
      : activeView === 'skills'
        ? '技能'
        : sessionTitle || '新对话';

  useEffect(() => {
    if (!layoutOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!layoutRef.current?.contains(event.target as Node)) {
        setLayoutOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLayoutOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [layoutOpen]);

  return (
    <header className={styles.topbar}>
      <div className={styles.left}>
        {sidebarCollapsed && (
          <GlassButton
            variant="lens"
            size="icon"
            className={styles.desktopExpandBtn}
            onClick={onExpandSidebar}
            aria-label="展开侧边栏"
          >
            <PanelLeftIcon size={16} />
          </GlassButton>
        )}

        <h2 className={styles.title}>{heading}</h2>
      </div>

      {activeView === 'chat' && (
        <div
          ref={layoutRef}
          className={`${styles.layoutMorph} ${
            layoutOpen ? styles.layoutMorphOpen : ''
          }`}
        >
          <button
            type="button"
            className={styles.layoutCircle}
            onClick={() => setLayoutOpen(true)}
            title="调整会话区域显示大小"
            aria-label="调整会话区域显示大小"
            aria-expanded={layoutOpen}
            tabIndex={layoutOpen ? -1 : 0}
          >
            <SlidersIcon size={16} />
          </button>

          <div
            className={styles.layoutSlider}
            role="radiogroup"
            aria-label="会话区域显示大小"
            aria-hidden={!layoutOpen}
          >
            <span
              className={styles.layoutGlider}
              aria-hidden="true"
              style={{ transform: `translateX(${activeLayoutIndex * 100}%)` }}
            />
            {LAYOUT_OPTIONS.map((opt) => {
              const selected = opt.value === chatLayout;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={layoutOpen ? 0 : -1}
                  className={`${styles.layoutOption} ${
                    selected ? styles.layoutOptionActive : ''
                  }`}
                  onClick={() => {
                    onChangeChatLayout(opt.value);
                    setLayoutOpen(false);
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className={styles.right}>
        {activeView === 'chat' && (
          <GlassButton
            variant="lens"
            size="sm"
            onClick={onOpenMemoryDrawer}
          >
            <BookIcon size={14} />
            <span>记忆{memoryDirty ? ' · 未保存' : ''}</span>
          </GlassButton>
        )}
      </div>
    </header>
  );
}
