import { useState } from 'react';
import { ChatPanel } from './components/ChatPanel';
import { MemoryDrawer } from './components/MemoryDrawer';
import { SessionSidebar } from './components/SessionSidebar';
import { useChat } from './hooks/useChat';

export function App() {
  const chat = useChat();
  const [memoryOpen, setMemoryOpen] = useState(false);

  return (
    <div className="layout">
      <SessionSidebar
        sessions={chat.sessions}
        activeSessionId={chat.activeSessionId}
        onSelect={(id) => void chat.selectSession(id)}
        onCreate={() => void chat.createSession()}
        onDelete={(id) => void chat.deleteSession(id)}
      />

      <ChatPanel
        messages={chat.messages}
        streamingText={chat.streamingText}
        toolTraces={chat.toolTraces}
        pendingConfirm={chat.pendingConfirm}
        isStreaming={chat.isStreaming}
        error={chat.error}
        onSend={chat.sendMessage}
        onConfirm={chat.respondConfirm}
        onOpenMemory={() => setMemoryOpen(true)}
      />

      <MemoryDrawer
        open={memoryOpen}
        content={chat.memoryContent}
        skills={chat.skills}
        onClose={() => setMemoryOpen(false)}
        onSave={chat.saveMemory}
      />
    </div>
  );
}
