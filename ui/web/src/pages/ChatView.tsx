import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Menu,
  Sparkles,
  Square,
  SquarePen,
  Wrench,
} from 'lucide-react';
import type { PromptMode, SessionDetail, ToolCallRecord } from '@dabai/shared';
import { MarkdownContent } from '../components/MarkdownContent';
import './ChatView.scss';

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在零密钥隔离沙箱里执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前沙箱环境和目录' },
  { title: '查询长期记忆', desc: '体验 OpenViking L0/L1/L2 按需读取', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '调用只读工具扫描当前目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

interface ChatViewProps {
  session: SessionDetail;
  errorBanner?: string | null;
  onOpenMenu: () => void;
  onNewChat: () => void;
  onSend: (text: string, mode?: PromptMode) => void;
  onAbort: () => void;
}

function ToolChip({ tool }: { tool: ToolCallRecord }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="chat__tool">
      <button type="button" onClick={() => setOpen((v) => !v)} className="chat__tool-head">
        <span className="chat__tool-left">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {tool.status === 'running' ? <Loader2 size={13} className="chat__spin" /> : <Wrench size={13} />}
          <code>{tool.name}</code>
        </span>
        <span className="chat__tool-meta">
          {tool.status === 'running' ? '执行中...' : tool.durationMs !== undefined ? `${tool.durationMs}ms` : tool.status}
        </span>
      </button>
      {open && (
        <div className="chat__tool-body">
          {Object.keys(tool.args).length > 0 && <pre>{JSON.stringify(tool.args, null, 2)}</pre>}
          {tool.result && <pre>{tool.result}</pre>}
        </div>
      )}
    </div>
  );
}

export function ChatView({ session, errorBanner, onOpenMenu, onNewChat, onSend, onAbort }: ChatViewProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const isRunning = session.status === 'running';
  const lastMsg = session.messages[session.messages.length - 1];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, lastMsg?.content, lastMsg?.toolCalls?.length, isRunning]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const submit = (text: string) => {
    if (!text.trim()) return;
    onSend(text, isRunning ? mode : undefined);
    setInput('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit(input);
    }
  };

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 1500);
  };

  const isEmpty = session.messages.length === 0;
  const showThinking =
    isRunning &&
    (lastMsg?.role !== 'assistant' || (!lastMsg.content && !lastMsg.toolCalls?.length));

  return (
    <main className="chat">
      <header className="chat__topbar">
        <button
          type="button"
          onClick={onOpenMenu}
          className="chat__topbar-btn"
          aria-label="打开对话列表"
        >
          <Menu size={19} />
        </button>
        <div className="chat__topbar-title">{isEmpty ? '新对话' : session.title}</div>
        <button
          type="button"
          onClick={onNewChat}
          className="chat__topbar-btn"
          aria-label="新建对话"
        >
          <SquarePen size={17} />
        </button>
      </header>

      {errorBanner && <div className="chat__error">{errorBanner}</div>}

      <div className="chat__stream">
        <div className="chat__inner">
          {isEmpty ? (
            <div className="chat__empty">
              <div className="chat__hero-wrap">
                <img src="/avatar.jpg" alt="Dabai" className="chat__hero-avatar" />
              </div>
              <h1 className="chat__greeting">你好，今天想处理点什么？</h1>
              <p className="chat__subtitle">我是 Dabai，对话已落盘本地 SQLite，运行中也可随时插话。</p>
              <div className="chat__prompts">
                {QUICK_PROMPTS.map((item) => (
                  <button key={item.title} type="button" onClick={() => submit(item.prompt)} className="chat__prompt">
                    <div className="chat__prompt-top">
                      <span>{item.title}</span>
                      <Sparkles size={13} />
                    </div>
                    <p>{item.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="chat__messages">
              {session.messages.map((msg, idx) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="chat__row chat__row--user">
                      <div className="chat__user-bubble">
                        {msg.deliveryMode && msg.deliveryMode !== 'prompt' && (
                          <span className="chat__tag">{msg.deliveryMode === 'steer' ? 'Steer' : 'Follow-up'}</span>
                        )}
                        {msg.content}
                      </div>
                    </div>
                  );
                }
                if (!msg.content && !msg.toolCalls?.length) return null;
                const streaming = isRunning && idx === session.messages.length - 1 && msg.content.length > 0;
                return (
                  <div key={msg.id} className="chat__row chat__row--assistant">
                    <img src="/avatar.jpg" alt="Dabai" className="chat__avatar" />
                    <div className="chat__body">
                      {msg.toolCalls?.length ? (
                        <div className="chat__tools">
                          {msg.toolCalls.map((t) => <ToolChip key={t.id} tool={t} />)}
                        </div>
                      ) : null}
                      {msg.content && <MarkdownContent content={msg.content} streaming={streaming} />}
                      {!streaming && msg.content && (
                        <div className="chat__actions">
                          <button type="button" onClick={() => copyText(msg.id, msg.content)} className="chat__copy">
                            {copiedId === msg.id ? <><Check size={13} /> 已复制</> : <><Copy size={13} /> 复制</>}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {showThinking && (
                <div className="chat__row chat__row--assistant">
                  <img src="/avatar.jpg" alt="Dabai" className="chat__avatar" />
                  <div className="chat__thinking"><span /><span /><span /></div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      <div className="chat__footer">
        <div className="chat__inner">
          {session.queue.length > 0 && (
            <div className="chat__queue">
              {session.queue.map((q) => (
                <div key={q.id} className="chat__queue-item">
                  <span className={`chat__tag chat__tag--${q.mode}`}>{q.mode === 'steer' ? 'Steer' : 'Follow-up'}</span>
                  <span>{q.content}</span>
                </div>
              ))}
            </div>
          )}

          {isRunning && (
            <div className="chat__running">
              <span>运行中可随时插话：</span>
              <div className="chat__modes">
                <button type="button" onClick={() => setMode('steer')} className={mode === 'steer' ? 'is-active' : ''}>
                  纠偏 Steer
                </button>
                <button type="button" onClick={() => setMode('follow_up')} className={mode === 'follow_up' ? 'is-active' : ''}>
                  排队 Follow-up
                </button>
              </div>
            </div>
          )}

          <div className="chat__composer">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={isRunning ? (mode === 'steer' ? '输入纠偏指令，本步后立刻生效...' : '输入排队任务，本轮完成后执行...') : '给 Dabai 发消息...'}
              className="chat__input"
            />
            {isRunning && (
              <button type="button" onClick={onAbort} className="chat__stop" title="停止生成">
                <Square size={13} fill="currentColor" />
              </button>
            )}
            <button type="button" disabled={!input.trim()} onClick={() => submit(input)} className="chat__send" title="发送">
              <ArrowUp size={17} strokeWidth={2.25} />
            </button>
          </div>
          <div className="chat__hint">Enter 发送 · Shift + Enter 换行</div>
        </div>
      </div>
    </main>
  );
}
