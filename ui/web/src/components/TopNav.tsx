import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Menu, SquarePen } from 'lucide-react';
import './TopNav.scss';

export interface TopNavTab {
  key: string;
  label: string;
  icon: ReactNode;
  dot?: 'amber' | 'red';
}

interface TopNavProps {
  tabs: TopNavTab[];
  activeKey: string;
  onSelect: (key: string) => void;
  onOpenMenu: () => void;
  onNewChat: () => void;
}

export function TopNav({ tabs, activeKey, onSelect, onOpenMenu, onNewChat }: TopNavProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const btn = btnRefs.current[activeKey];
    if (!btn) return;
    setThumb({
      left: btn.offsetLeft,
      width: btn.offsetWidth,
      ready: true,
    });
  }, [activeKey]);

  const tabsSig = tabs.map((t) => `${t.key}:${t.dot ?? ''}`).join('|');

  useLayoutEffect(() => {
    measure();
    const raf = window.requestAnimationFrame(measure);
    window.addEventListener('resize', measure);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && trackRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(trackRef.current);
    }
    void document.fonts?.ready.then(measure).catch(() => {});

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [measure, tabsSig]);

  return (
    <header className="top-nav">
      <button
        type="button"
        onClick={onOpenMenu}
        className="top-nav__mobile-btn"
        aria-label="打开对话列表"
      >
        <Menu size={19} />
      </button>

      <div ref={trackRef} className="top-nav__track" role="tablist" aria-label="页面切换">
        <span
          className={`top-nav__thumb${thumb.ready ? ' top-nav__thumb--ready' : ''}`}
          style={{
            width: thumb.width,
            transform: `translateX(${thumb.left}px)`,
          }}
          aria-hidden="true"
        />

        {tabs.map((tab) => {
          const isActive = tab.key === activeKey;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                btnRefs.current[tab.key] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelect(tab.key)}
              className={`top-nav__tab${isActive ? ' top-nav__tab--active' : ''}`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.dot && <span className={`top-nav__dot top-nav__dot--${tab.dot}`} aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onNewChat}
        className="top-nav__mobile-btn"
        aria-label="新建对话"
      >
        <SquarePen size={17} />
      </button>
    </header>
  );
}
