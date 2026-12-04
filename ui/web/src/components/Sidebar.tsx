import { MessageSquare, SquarePen, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { SessionSummary } from '@dabai/shared';
import './Sidebar.scss';

interface SidebarProps {
  sessions: SessionSummary[];
  activeId?: string;
  onCreate: () => void;
  onDelete: (id: string) => void;
}

export function Sidebar({ sessions, activeId, onCreate, onDelete }: SidebarProps) {
  const navigate = useNavigate();

  return (
    <aside className="sidebar">
      <div className="sidebar__header">
        <div className="sidebar__brand">
          <img src="/avatar.jpg" alt="Dabai" className="sidebar__logo" />
          <div className="sidebar__brand-text">
            <span className="sidebar__name">Dabai</span>
            <span className="sidebar__tag">Personal Agent</span>
          </div>
        </div>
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
              onClick={() => navigate(`/c/${session.id}`)}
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
        <span className="sidebar__status-dot" />
        <span className="sidebar__status-text">Pi Durable · Memory · Sandbox</span>
      </div>
    </aside>
  );
}
