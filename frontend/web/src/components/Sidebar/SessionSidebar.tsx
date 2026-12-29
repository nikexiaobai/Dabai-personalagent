import { useState } from 'react';
import type { DabaiAvatarOption } from '../../hooks/useAvatar';
import type { ActiveWorkspaceView, SessionSummary } from '../../types/agent';
import { GlassButton, GlassSearchInput } from '../Glass/GlassPrimitives';
import {
  BookIcon,
  BrainIcon,
  MessageIcon,
  PanelLeftIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from '../icons/Icons';
import styles from './SessionSidebar.module.css';

interface SessionSidebarProps {
  activeView: ActiveWorkspaceView;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  avatar: DabaiAvatarOption;
  avatarIndex: number;
  totalAvatars: number;
  collapsed: boolean;
  mobileOpen: boolean;
  onCycleAvatar: () => void;
  onCloseMobile: () => void;
  onToggleCollapse: () => void;
  onChangeView: (view: ActiveWorkspaceView) => void;
  onCreateSession: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
}

function groupSessions(sessions: SessionSummary[]) {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const sevenDaysAgo = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const groups: Array<{ label: string; items: SessionSummary[] }> = [
    { label: '今天', items: [] },
    { label: '近七天', items: [] },
    { label: '更早', items: [] },
  ];

  for (const session of sessions) {
    const time = new Date(session.updatedAt).getTime();
    if (time >= startOfToday) {
      groups[0].items.push(session);
    } else if (time >= sevenDaysAgo) {
      groups[1].items.push(session);
    } else {
      groups[2].items.push(session);
    }
  }

  return groups.filter((group) => group.items.length > 0);
}

export function SessionSidebar({
  activeView,
  sessions,
  activeSessionId,
  avatar,
  avatarIndex,
  totalAvatars,
  collapsed,
  mobileOpen,
  onCycleAvatar,
  onCloseMobile,
  onToggleCollapse,
  onChangeView,
  onCreateSession,
  onSelectSession,
  onDeleteSession,
}: SessionSidebarProps) {
  const [search, setSearch] = useState('');

  const filteredSessions = sessions.filter((s) =>
    s.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const grouped = groupSessions(filteredSessions);

  return (
    <>
      {mobileOpen && (
        <div
          className={styles.mobileBackdrop}
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`${styles.sidebar} ${collapsed ? styles.collapsed : ''} ${
          mobileOpen ? styles.mobileOpen : ''
        }`}
        aria-label="导航与会话列表"
      >
        <div className={styles.brandBar}>
          <div className={styles.brand}>
            <button
              type="button"
              className={styles.avatarBtn}
              onClick={onCycleAvatar}
              title={`Dabai (${avatarIndex + 1}/${totalAvatars})`}
              aria-label={`切换头像 (${avatarIndex + 1}/${totalAvatars})`}
            >
              <img
                src={avatar.src}
                alt="Dabai"
                className={styles.brandAvatar}
                style={{ objectPosition: avatar.objectPosition }}
                width={34}
                height={34}
              />
            </button>
            <span className={styles.brandName}>Dabai</span>
          </div>

          <GlassButton
            variant="ghost"
            size="icon"
            className={styles.collapseBtn}
            onClick={onToggleCollapse}
            aria-label="收起侧边栏"
          >
            <PanelLeftIcon size={17} />
          </GlassButton>
          <GlassButton
            variant="ghost"
            size="icon"
            className={styles.mobileCloseBtn}
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
          >
            <XIcon size={17} />
          </GlassButton>
        </div>

        <div className={styles.primaryActionWrap}>
          <GlassButton
            variant="lens"
            size="md"
            fullWidth
            className={styles.newChatBtn}
            onClick={() => {
              onCreateSession();
              onCloseMobile();
            }}
          >
            <PlusIcon size={16} />
            <span>新建对话</span>
          </GlassButton>
        </div>

        <nav className={styles.workspaceNav} aria-label="主导航">
          <button
            type="button"
            className={`${styles.navItem} ${
              activeView === 'chat' ? styles.navItemActive : ''
            }`}
            aria-current={activeView === 'chat' ? 'page' : undefined}
            onClick={() => {
              onChangeView('chat');
              onCloseMobile();
            }}
          >
            <MessageIcon size={16} />
            <span>对话</span>
          </button>
          <button
            type="button"
            className={`${styles.navItem} ${
              activeView === 'memory' ? styles.navItemActive : ''
            }`}
            aria-current={activeView === 'memory' ? 'page' : undefined}
            onClick={() => {
              onChangeView('memory');
              onCloseMobile();
            }}
          >
            <BrainIcon size={16} />
            <span>记忆</span>
          </button>
          <button
            type="button"
            className={`${styles.navItem} ${
              activeView === 'skills' ? styles.navItemActive : ''
            }`}
            aria-current={activeView === 'skills' ? 'page' : undefined}
            onClick={() => {
              onChangeView('skills');
              onCloseMobile();
            }}
          >
            <BookIcon size={16} />
            <span>技能</span>
          </button>
        </nav>

        <div className={styles.searchWrap}>
          <GlassSearchInput
            value={search}
            onChange={setSearch}
            placeholder="搜索会话..."
            ariaLabel="搜索会话"
            icon={<SearchIcon size={15} />}
            clearIcon={<XIcon size={12} />}
          />
        </div>

        <div className={styles.sessionList}>
          {grouped.length === 0 ? (
            <div className={styles.emptySessions}>暂无会话</div>
          ) : (
            grouped.map((group) => (
              <div key={group.label} className={styles.sessionGroup}>
                <div className={styles.groupLabel}>{group.label}</div>
                {group.items.map((session) => {
                  const isActive =
                    activeView === 'chat' && session.id === activeSessionId;

                  return (
                    <div
                      key={session.id}
                      className={`${styles.sessionItem} ${
                        isActive ? styles.sessionItemActive : ''
                      }`}
                    >
                      <button
                        type="button"
                        className={styles.sessionSelectBtn}
                        onClick={() => {
                          onSelectSession(session.id);
                          onCloseMobile();
                        }}
                      >
                        <span className={styles.sessionTitle}>{session.title}</span>
                      </button>

                      <div className={styles.sessionActions}>
                        <button
                          type="button"
                          className={styles.sessionActionBtn}
                          onClick={() => onDeleteSession(session.id)}
                          aria-label={`删除 ${session.title}`}
                        >
                          <TrashIcon size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </aside>
    </>
  );
}
