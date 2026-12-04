import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Check, Copy, Sparkles, X } from 'lucide-react';
import type { Session } from '@dabai/shared';
import { MarkdownContent } from '../components/MarkdownContent';
import './ChatView.scss';

const QUICK_PROMPTS = [
  {
    title: '整理今日待办',
    desc: '按优先级梳理今天要推进的事情',
    prompt: '帮我整理今天的工作待办，按重要程度排出前三件事',
  },
  {
    title: '解释技术思路',
    desc: '用大白话讲清一个复杂概念',
    prompt: '用最通俗的例子给我讲讲 SSE 流式传输和 WebSocket 的区别',
  },
  {
    title: '写一段代码草稿',
    desc: '快速起个简洁干净的 TypeScript 模块',
    prompt: '帮我写一个极简的 TypeScript 重试函数，带最大次数和超时控制',
  },
];

interface ChatViewProps {
  session: Session;
  isThinking: boolean;
  onSend: (text: string) => void;
  onDecision: (actionId: string, decision: 'approved' | 'rejected') => void;
}

export function ChatView({ session, isThinking, onSend, onDecision }: ChatViewProps) {
  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const lastMessage = session.messages[session.messages.length - 1];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, lastMessage?.content, isThinking]);

  // 自动调节输入框高度
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const submit = (text: string) => {
    if (!text.trim() || isThinking) return;
    onSend(text);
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
  const showThinkingDots = isThinking && lastMessage?.role !== 'assistant';

  return (
    <main className="chat">
      {/* Minimal Top Bar */}
      <header className="chat__topbar">
        <div className="chat__topbar-title">{isEmpty ? '新对话' : session.title}</div>
      </header>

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
                我是 Dabai，随时给我派活、聊想法，或者直接试下面这些。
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
                  !isUser && isThinking && idx === session.messages.length - 1;

                if (isUser) {
                  return (
                    <div key={msg.id} className="chat__row chat__row--user">
                      <div className="chat__user-bubble">{msg.content}</div>
                    </div>
                  );
                }

                return (
                  <div key={msg.id} className="chat__row chat__row--assistant">
                    <img src="/avatar.jpg" alt="Dabai" className="chat__avatar" />
                    <div className="chat__assistant-body">
                      <MarkdownContent content={msg.content} streaming={isStreamingThis} />

                      {msg.action && (
                        <div className="chat__action">
                          <div className="chat__action-title">需要确认后执行</div>
                          <p className="chat__action-desc">{msg.action.description}</p>

                          {msg.action.status === 'pending' ? (
                            <div className="chat__action-buttons">
                              <button
                                type="button"
                                onClick={() => onDecision(msg.action!.id, 'rejected')}
                                className="chat__btn chat__btn--ghost"
                              >
                                <X size={14} />
                                拒绝
                              </button>
                              <button
                                type="button"
                                onClick={() => onDecision(msg.action!.id, 'approved')}
                                className="chat__btn chat__btn--primary"
                              >
                                <Check size={14} />
                                同意执行
                              </button>
                            </div>
                          ) : (
                            <div className="chat__action-status">
                              {msg.action.status === 'approved' ? '已同意执行' : '已拒绝'}
                            </div>
                          )}
                        </div>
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
          <div className="chat__composer">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="给 Dabai 发消息..."
              className="chat__input"
            />
            <button
              type="button"
              disabled={!input.trim() || isThinking}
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
