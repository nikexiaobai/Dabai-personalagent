import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  ListEnd,
  Loader2,
  Sparkles,
  Square,
  Wrench,
} from 'lucide-react';
import type { SessionDetail, ToolExecutionRecord } from '@dabai/shared';
import { MarkdownContent } from '../components/MarkdownContent';
import './ChatView.scss';

const QUICK_PROMPTS = [
  {
    title: '查看项目结构',
    desc: '调用只读工具扫描 Dabai 当前目录',
    prompt: '帮我看看这个项目根目录下有哪些文件和文件夹',
  },
  {
    title: '查询当前时间',
    desc: '体验 Pi Agent Loop 的 L0 工具循环',
    prompt: '现在几点了？顺便告诉我今天星期几',
  },
  {
    title: '解读项目规范',
    desc: '读取 docs/SPEC.md 并总结关键红线',
    prompt: '帮我读一下 docs/SPEC.md，用 3 句话总结最关键的规范',
  },
];

interface ChatViewProps {
  session: SessionDetail;
  errorBanner?: string | null;
  onSend: (text: string, mode?: 'steer' | 'follow_up') => void;
  onAbort: () => void;
}

function ToolCallItem({ tool }: { tool: ToolExecutionRecord }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="chat__tool-chip">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="chat__tool-chip-head"
      >
        <span className="chat__tool-chip-left">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {tool.status === 'running' ? (
            <Loader2 size={13} className="chat__spin" />
          ) : (
            <Wrench size={13} />
          )}
          <code className="chat__tool-chip-name">{tool.name}</code>
          <span className="chat__tool-chip-tier">{tool.riskTier}</span>
        </span>
        <span className="chat__tool-chip-meta">
          {tool.status === 'running'
            ? '执行中...'
            : tool.durationMs !== undefined
              ? `${tool.durationMs}ms`
              : tool.status}
        </span>
      </button>

      {open && (
        <div className="chat__tool-chip-body">
          {Object.keys(tool.args).length > 0 && (
            <pre className="chat__tool-chip-pre">{JSON.stringify(tool.args, null, 2)}</pre>
          )}
          {tool.result && <pre className="chat__tool-chip-pre">{tool.result}</pre>}
        </div>
      )}
    </div>
  );
}

export function ChatView({ session, errorBanner, onSend, onAbort }: ChatViewProps) {
  const [input, setInput] = useState('');
  const [queueMode, setQueueMode] = useState<'steer' | 'follow_up'>('steer');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isRunning = session.status === 'running';
  const lastMessage = session.messages[session.messages.length - 1];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, lastMessage?.content, lastMessage?.toolCalls?.length, isRunning]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const submit = (text: string) => {
    if (!text.trim()) return;
    onSend(text, isRunning ? queueMode : undefined);
    setInput('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit(input);
    }
  };

  const handleCopy = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const isEmpty = session.messages.length === 0;
  const showThinkingDots =
    isRunning &&
    (lastMessage?.role !== 'assistant' ||
      (!lastMessage.content && (!lastMessage.toolCalls || lastMessage.toolCalls.length === 0)));

  return (
    <main className="chat">
      {/* Minimal Top Bar */}
      <header className="chat__topbar">
        <div className="chat__topbar-title">{isEmpty ? '新对话' : session.title}</div>
      </header>

      {errorBanner && <div className="chat__error-banner">{errorBanner}</div>}

      {/* Scrollable Stream */}
      <div className="chat__stream">
        <div className="chat__inner">
          {isEmpty ? (
            <div className="chat__empty">
              <div className="chat__hero-wrap">
                <img src="/avatar.jpg" alt="Dabai" className="chat__hero-avatar" />
              </div>
              <h1 className="chat__greeting">你好，今天想处理点什么？</h1>
              <p className="chat__subtitle">
                我是 Dabai，对话已持久化到本地 SQLite，运行中也可随时插话纠偏。
              </p>

              <div className="chat__prompt-grid">
                {QUICK_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => submit(item.prompt)}
                    className="chat__prompt-card"
                  >
                    <div className="chat__prompt-card-top">
                      <span className="chat__prompt-card-title">{item.title}</span>
                      <Sparkles size={13} className="chat__prompt-card-icon" />
                    </div>
                    <p className="chat__prompt-card-desc">{item.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="chat__messages">
              {session.messages.map((msg, idx) => {
                const isUser = msg.role === 'user';
                const isStreamingThis =
                  !isUser &&
                  isRunning &&
                  idx === session.messages.length - 1 &&
                  msg.content.length > 0;

                if (isUser) {
                  return (
                    <div key={msg.id} className="chat__row chat__row--user">
                      <div className="chat__user-bubble">
                        {msg.deliveryMode && msg.deliveryMode !== 'prompt' && (
                          <span className="chat__delivery-tag">
                            {msg.deliveryMode === 'steer' ? '纠偏 Steer' : '跟进 Follow-up'}
                          </span>
                        )}
                        {msg.content}
                      </div>
                    </div>
                  );
                }

                // 尚未吐字也未调工具的占位 assistant 消息交给下方的思考动画展示
                if (!msg.content && (!msg.toolCalls || msg.toolCalls.length === 0)) {
                  return null;
                }

                return (
                  <div key={msg.id} className="chat__row chat__row--assistant">
                    <img src="/avatar.jpg" alt="Dabai" className="chat__avatar" />
                    <div className="chat__assistant-body">
                      {msg.toolCalls && msg.toolCalls.length > 0 && (
                        <div className="chat__tool-list">
                          {msg.toolCalls.map((tool) => (
                            <ToolCallItem key={tool.id} tool={tool} />
                          ))}
                        </div>
                      )}

                      {msg.content && (
                        <MarkdownContent content={msg.content} streaming={isStreamingThis} />
                      )}

                      {!isStreamingThis && msg.content && (
                        <div className="chat__msg-tools">
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.content)}
                            className="chat__tool-btn"
                            title="复制回复"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check size={13} />
                                <span>已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy size={13} />
                                <span>复制</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {showThinkingDots && (
                <div className="chat__row chat__row--assistant">
                  <img src="/avatar.jpg" alt="Dabai" className="chat__avatar" />
                  <div className="chat__thinking" aria-label="正在思考">
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {/* Elevated Floating Composer */}
      <div className="chat__composer-area">
        <div className="chat__composer-shell">
          {/* Pi 排队中的 Steer / Follow-up 提示条 */}
          {session.queue.length > 0 && (
            <div className="chat__queue-bar">
              {session.queue.map((q) => (
                <div key={q.id} className="chat__queue-item">
                  <span
                    className={`chat__queue-badge chat__queue-badge--${q.mode}`}
                  >
                    {q.mode === 'steer' ? 'Steer' : 'Follow-up'}
                  </span>
                  <span className="chat__queue-text">{q.content}</span>
                </div>
              ))}
            </div>
          )}

          {/* 运行中模式切换：Steer 立刻纠偏 vs Follow-up 排队跟进 */}
          {isRunning && (
            <div className="chat__running-bar">
              <span className="chat__running-hint">正在运行中，可随时插话：</span>
              <div className="chat__mode-switch">
                <button
                  type="button"
                  onClick={() => setQueueMode('steer')}
                  className={`chat__mode-btn${queueMode === 'steer' ? ' chat__mode-btn--active' : ''}`}
                >
                  <Compass size={12} />
                  立刻纠偏 Steer
                </button>
                <button
                  type="button"
                  onClick={() => setQueueMode('follow_up')}
                  className={`chat__mode-btn${queueMode === 'follow_up' ? ' chat__mode-btn--active' : ''}`}
                >
                  <ListEnd size={12} />
                  完成后跟进 Follow-up
                </button>
              </div>
            </div>
          )}

          <div className="chat__composer">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                isRunning
                  ? queueMode === 'steer'
                    ? '输入纠偏指令，当前步结束后立即生效...'
                    : '输入后续任务，等本轮全部完成后自动执行...'
                  : '给 Dabai 发消息...'
              }
              className="chat__input"
            />
            {isRunning && (
              <button
                type="button"
                onClick={onAbort}
                className="chat__stop"
                title="停止生成"
                aria-label="停止生成"
              >
                <Square size={13} fill="currentColor" />
              </button>
            )}
            <button
              type="button"
              disabled={!input.trim()}
              onClick={() => submit(input)}
              className="chat__send"
              title="发送 (Enter)"
              aria-label="发送"
            >
              <ArrowUp size={17} strokeWidth={2.25} />
            </button>
          </div>
          <div className="chat__hint">Enter 发送 · Shift + Enter 换行</div>
        </div>
      </div>
    </main>
  );
}
