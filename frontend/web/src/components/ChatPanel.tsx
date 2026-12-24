import { useState, type FormEvent } from 'react';
import type {
  ChatMessage,
  ConfirmRequestEvent,
  ToolTraceItem,
} from '../api/client';
import { ConfirmCard } from './ConfirmCard';

const AVATARS = [
  { id: 'christmas', label: '圣诞大白', src: '/avatar.jpg' },
  { id: 'classic', label: '经典大白', src: '/avatar-classic.jpg' },
  { id: 'stare', label: '盯盯大白', src: '/avatar-stare.png' },
] as const;

interface ChatPanelProps {
  messages: ChatMessage[];
  streamingText: string;
  toolTraces: ToolTraceItem[];
  pendingConfirm: ConfirmRequestEvent | null;
  isStreaming: boolean;
  error: string | null;
  onSend: (text: string) => Promise<void>;
  onConfirm: (approved: boolean) => Promise<void>;
  onOpenMemory: () => void;
}

export function ChatPanel({
  messages,
  streamingText,
  toolTraces,
  pendingConfirm,
  isStreaming,
  error,
  onSend,
  onConfirm,
  onOpenMemory,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [avatarIdx, setAvatarIdx] = useState(0);

  const currentAvatar = AVATARS[avatarIdx] ?? AVATARS[0];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isStreaming) return;
    const text = input;
    setInput('');
    await onSend(text);
  };

  return (
    <main className="chat-main">
      <header className="chat-header">
        <div className="assistant-badge">
          <img
            src={currentAvatar.src}
            alt={currentAvatar.label}
            className="avatar-img"
          />
          <div>
            <strong>Dabai</strong>
            <span>{currentAvatar.label}</span>
          </div>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAvatarIdx((i) => (i + 1) % AVATARS.length)}
          >
            切换头像
          </button>
          <button type="button" className="btn btn-sm" onClick={onOpenMemory}>
            MEMORY.md
          </button>
        </div>
      </header>

      <div className="message-stream">
        {messages.length === 0 && !isStreaming && (
          <div className="empty-state">
            <img
              src={currentAvatar.src}
              alt={currentAvatar.label}
              className="empty-avatar"
            />
            <h3>你好，我是 Dabai（V0 极简版）</h3>
            <p>
              我可以读写工作区文件、执行命令脚本（确认后运行）、抓取网页，并与你共编
              MEMORY.md。
            </p>
          </div>
        )}

        {messages
          .filter((msg) => msg.role === 'user' || msg.role === 'assistant')
          .map((msg) => (
            <div key={msg.id} className={`bubble bubble-${msg.role}`}>
              <div className="bubble-role">
                {msg.role === 'user' ? '你' : 'Dabai'}
              </div>
              <div className="bubble-text">{msg.content || '（工具调用）'}</div>
            </div>
          ))}

        {toolTraces.length > 0 && (
          <div className="tool-trace-list">
            {toolTraces.map((trace) => (
              <details key={trace.callId} className="tool-trace">
                <summary>
                  <span className={`trace-dot trace-${trace.status}`} />
                  <code>{trace.tool}</code>
                  <span className="trace-status">{trace.status}</span>
                </summary>
                <pre>{JSON.stringify(trace.args, null, 2)}</pre>
                {trace.output && <pre className="trace-out">{trace.output}</pre>}
              </details>
            ))}
          </div>
        )}

        {pendingConfirm && (
          <ConfirmCard
            request={pendingConfirm}
            onDecision={(approved) => void onConfirm(approved)}
          />
        )}

        {isStreaming && (
          <div className="bubble bubble-assistant">
            <div className="bubble-role">Dabai</div>
            <div className="bubble-text">
              {streamingText || '思考中…'}
            </div>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}
      </div>

      <form className="composer" onSubmit={(e) => void handleSubmit(e)}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="输入消息，例如：帮我看看 data/MEMORY.md 或整理今日简报…"
          disabled={isStreaming}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={isStreaming || !input.trim()}
        >
          {isStreaming ? '生成中…' : '发送'}
        </button>
      </form>
    </main>
  );
}
