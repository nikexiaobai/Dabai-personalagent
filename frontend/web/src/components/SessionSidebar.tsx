import type { SessionSummary } from '../api/client';

interface SessionSidebarProps {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
}

export function SessionSidebar({
  sessions,
  activeSessionId,
  onSelect,
  onCreate,
  onDelete,
}: SessionSidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="brand">
          <strong>Dabai</strong>
          <span>V0 个人助理</span>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onCreate}>
          + 新对话
        </button>
      </div>

      <div className="session-list">
        {sessions.map((session) => (
          <div
            key={session.id}
            className={`session-item ${session.id === activeSessionId ? 'active' : ''}`}
          >
            <button
              type="button"
              className="session-select"
              onClick={() => onSelect(session.id)}
              title={session.title}
            >
              <span className="session-title">{session.title}</span>
              <span className="session-meta">{session.messageCount} 条消息</span>
            </button>
            <button
              type="button"
              className="session-delete"
              aria-label={`删除 ${session.title}`}
              onClick={() => onDelete(session.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}
