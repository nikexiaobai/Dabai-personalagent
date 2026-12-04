import { useEffect } from 'react';
import { MessageSquare, SquarePen, Trash2, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { SessionSummary } from '@dabai/shared';
import './Sidebar.scss';

interface SidebarProps {
  sessions: SessionSummary[];
  activeId?: string;
  open: boolean;
  onClose: () => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
}

export function Sidebar({ sessions, activeId, open, onClose, onCreate, onDelete }: SidebarProps) {
  const navigate = useNavigate();
  const runningCount = sessions.filter((s) => s.status === 'running').length;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleSelect = (id: string) => {
    navigate(`/c/${id}`);
    onClose();
  };

  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={onClose} aria-hidden="true" />}

      <aside className={`sidebar${open ? ' sidebar--open' : ''}`}>
        <div className="sidebar__header">
          <div className="sidebar__brand">
            <img src="/avatar.jpg" alt="Dabai" className="sidebar__logo" />
            <div className="sidebar__brand-text">
              <span className="sidebar__name">Dabai</span>
              <span className="sidebar__tag">Personal Agent</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="sidebar__close"
            aria-label="关闭侧边栏"
          >
            <X size={18} />
          </button>
        </div>

        <div className="sidebar__actions">
          <button type="button" onClick={onCreate} className="sidebar__new">
            <SquarePen size={15} />
            <span>新建对话</span>
          </button>
        </div>

        <div className="sidebar__section-title">最近对话</div>

        <nav className="sidebar__nav">
          {sessions.map((session) => {
            const active = session.id === activeId;
            const isRunning = session.status === 'running';
            return (
              <div
                key={session.id}
                onClick={() => handleSelect(session.id)}
                className={`sidebar__item${active ? ' sidebar__item--active' : ''}`}
              >
                <div className="sidebar__label">
                  {isRunning ? (
                    <span className="sidebar__running-dot" title="后台运行中" />
                  ) : (
                    <MessageSquare size={14} className="sidebar__item-icon" />
                  )}
                  <span>{session.title}</span>
                </div>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(session.id);
                    }}
                    className="sidebar__delete"
                    title="删除对话"
                    aria-label="删除对话"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </nav>

        <div className="sidebar__footer">
          <div className="sidebar__status-card">
            <div className="sidebar__status-left">
              <span
                className={`sidebar__status-dot${runningCount > 0 ? ' sidebar__status-dot--busy' : ''}`}
              />
              <span className="sidebar__status-text">
                {runningCount > 0 ? `正在处理 ${runningCount} 个任务` : 'Dabai 已就绪'}
              </span>
            </div>
            <span className="sidebar__status-count">{sessions.length} 对话</span>
          </div>
        </div>
      </aside>
    </>
  );
}
