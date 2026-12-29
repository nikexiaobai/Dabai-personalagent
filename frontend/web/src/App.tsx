import { useCallback, useRef, useState } from 'react';
import { ChatPanel } from './components/Chat/ChatPanel';
import { KnowledgeView } from './components/Knowledge/KnowledgeView';
import { MemoryDrawer } from './components/Knowledge/MemoryDrawer';
import { SessionSidebar } from './components/Sidebar/SessionSidebar';
import { TopBar } from './components/TopBar/TopBar';
import { useAvatar } from './hooks/useAvatar';
import { useMemory } from './hooks/useMemory';
import { useWorkspace } from './hooks/useWorkspace';
import type { ChatLayoutMode } from './types/agent';
import styles from './App.module.css';

const CHAT_LAYOUT_KEY = 'dabai.chat-layout';

function loadChatLayout(): ChatLayoutMode {
  try {
    const value = window.localStorage.getItem(CHAT_LAYOUT_KEY);
    return value === 'wide' || value === 'fill' ? value : 'default';
  } catch {
    return 'default';
  }
}

export function App() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [chatLayout, setChatLayout] = useState<ChatLayoutMode>(() =>
    loadChatLayout(),
  );

  const handleChatLayoutChange = useCallback((mode: ChatLayoutMode) => {
    setChatLayout(mode);
    try {
      window.localStorage.setItem(CHAT_LAYOUT_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const refreshMemoryRef = useRef<(() => Promise<void>) | null>(null);
  const handleMemoryChanged = useCallback(() => {
    void refreshMemoryRef.current?.();
  }, []);

  const { avatar, avatarIndex, totalAvatars, cycleAvatar } = useAvatar();
  const workspace = useWorkspace(handleMemoryChanged);
  const memory = useMemory(workspace.apiSettings.baseUrl);
  refreshMemoryRef.current = memory.refresh;

  return (
    <div className={styles.shell}>
      <SessionSidebar
        activeView={workspace.activeView}
        sessions={workspace.sessions}
        activeSessionId={workspace.activeSessionId}
        avatar={avatar}
        avatarIndex={avatarIndex}
        totalAvatars={totalAvatars}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onCycleAvatar={cycleAvatar}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onChangeView={workspace.setActiveView}
        onCreateSession={() => void workspace.createNewSession()}
        onSelectSession={(id) => void workspace.selectSession(id)}
        onDeleteSession={(id) => void workspace.deleteSession(id)}
      />

      <main className={styles.main}>
        <TopBar
          activeView={workspace.activeView}
          sessionTitle={workspace.activeSession?.title ?? '新对话'}
          sidebarCollapsed={sidebarCollapsed}
          memoryDirty={memory.isDirty}
          chatLayout={chatLayout}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onOpenMemoryDrawer={() => setMemoryDrawerOpen(true)}
          onChangeChatLayout={handleChatLayoutChange}
        />

        {workspace.activeView === 'chat' ? (
          <ChatPanel
            messages={workspace.messages}
            isStreaming={workspace.isStreaming}
            pendingDraft={workspace.pendingDraft}
            avatar={avatar}
            avatarIndex={avatarIndex}
            totalAvatars={totalAvatars}
            layoutMode={chatLayout}
            onCycleAvatar={cycleAvatar}
            onClearDraft={workspace.clearDraft}
            onSend={(text, attachments) => void workspace.sendMessage(text, attachments)}
            onStop={workspace.stopStreaming}
            onRespondConfirm={(id, approved) =>
              void workspace.respondConfirm(id, approved)
            }
            onRegenerate={workspace.regenerateLast}
          />
        ) : (
          <KnowledgeView
            section={workspace.activeView}
            memoryContent={memory.memoryContent}
            savedContent={memory.savedContent}
            isDirty={memory.isDirty}
            saving={memory.saving}
            lastSavedAt={memory.lastSavedAt}
            error={memory.error}
            skills={memory.skills}
            onMemoryChange={memory.setMemoryContent}
            onSaveMemory={memory.saveMemory}
            onQuoteToChat={workspace.queueDraft}
          />
        )}
      </main>

      <MemoryDrawer
        open={memoryDrawerOpen}
        content={memory.memoryContent}
        savedContent={memory.savedContent}
        isDirty={memory.isDirty}
        saving={memory.saving}
        lastSavedAt={memory.lastSavedAt}
        error={memory.error}
        onChange={memory.setMemoryContent}
        onSave={memory.saveMemory}
        onClose={() => setMemoryDrawerOpen(false)}
        onOpenFullKnowledge={() => workspace.setActiveView('memory')}
      />
    </div>
  );
}

export default App;
