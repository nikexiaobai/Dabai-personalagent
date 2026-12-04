import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  Play,
  Settings,
  Sparkles,
  Square,
  Wrench,
} from 'lucide-react';
import type { AgentProfile, PromptMode, SessionDetail, ToolCallRecord } from '@dabai/shared';
import { AgentAvatar, type AgentAvatarState } from '../components/AgentAvatar';
import { AssistantScene, type AssistantSceneState } from '../components/AssistantScene';
import { MarkdownContent } from '../components/MarkdownContent';
import './ChatView.scss';

const READ_TOOLS = new Set(['memory_search', 'memory_read', 'read_workspace_file', 'list_workspace_files']);

const LIVE_STATE_LABEL: Partial<Record<AgentAvatarState, string>> = {
  listening: '正在倾听...',
  thinking: '敲键盘中...',
  working: '处理任务中...',
  speaking: '敲字回复中...',
  celebrate: '搞定啦',
};

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在零密钥隔离沙箱里执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前沙箱环境和目录' },
  { title: '查询长期记忆', desc: '体验 OpenViking L0/L1/L2 按需读取', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '调用只读工具扫描当前目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

interface ChatViewProps {
  session: SessionDetail;
  agent?: AgentProfile | null;
  errorBanner?: string | null;
  onSend: (text: string, mode?: PromptMode) => void;
  onAbort: () => void;
  onEditAgent?: () => void;
  onTriggerAgent?: () => void;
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

function AssistantAvatar({
  agent,
  state = 'idle',
  animated = false,
}: {
  agent?: AgentProfile | null;
  state?: AgentAvatarState;
  animated?: boolean;
}) {
  return (
    <AgentAvatar
      avatar={agent?.avatar ?? 'dabai'}
      name={agent?.name ?? '大白'}
      size="sm"
      state={state}
      animated={animated}
      interactive={animated}
      rounded
      className="chat__msg-avatar"
    />
  );
}

export function ChatView({
  session,
  agent,
  errorBanner,
  onSend,
  onAbort,
  onEditAgent,
  onTriggerAgent,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [justFinished, setJustFinished] = useState(false);
  const prevRunningRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const isRole = Boolean(agent && !agent.isDefault);
  const isRunning = session.status === 'running';
  const lastMsg = session.messages[session.messages.length - 1];
  const runningTool =
    isRunning && lastMsg?.role === 'assistant'
      ? lastMsg.toolCalls?.find((t) => t.status === 'running')
      : undefined;
  const hasRunningTool = Boolean(runningTool);
  const isStreamingText = Boolean(
    isRunning && lastMsg?.role === 'assistant' && lastMsg.content.length > 0 && !hasRunningTool,
  );

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = isRunning;
    if (wasRunning && !isRunning && lastMsg?.role === 'assistant' && lastMsg.content.length > 0) {
      setJustFinished(true);
      const timer = window.setTimeout(() => setJustFinished(false), 2200);
      return () => window.clearTimeout(timer);
    }
  }, [isRunning, lastMsg?.id, lastMsg?.role, lastMsg?.content.length]);

  const liveAvatarState: AgentAvatarState = hasRunningTool
    ? 'working'
    : isStreamingText
      ? 'speaking'
      : isRunning
        ? 'thinking'
        : justFinished
          ? 'celebrate'
          : input.trim().length > 0
            ? 'listening'
            : 'idle';

  const liveSceneState: AssistantSceneState = runningTool
    ? READ_TOOLS.has(runningTool.name)
      ? 'reading'
      : 'typing'
    : isRunning
      ? 'typing'
      : justFinished
        ? 'celebrate'
        : input.trim().length > 0
          ? 'listening'
          : 'idle';

  const liveSceneCaption = runningTool
    ? runningTool.name === 'sandbox_exec'
      ? '正在电脑前敲代码并在云沙箱运行'
      : runningTool.name.startsWith('memory_')
        ? '正在翻阅长期记忆资料'
        : READ_TOOLS.has(runningTool.name)
          ? '正在查阅项目文件'
          : '正在电脑前调用工具处理'
    : isStreamingText
      ? '正在电脑前敲字回复你'
      : isRunning
        ? '正在电脑前敲键盘处理中'
        : justFinished
          ? '搞定啦！'
          : '正在认真听你输入';

  const liveStateLabel = LIVE_STATE_LABEL[liveAvatarState];
  const lastAssistantIdx = (() => {
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      if (session.messages[i].role === 'assistant') return i;
    }
    return -1;
  })();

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

  const scheduleLabel = agent?.schedule?.enabled
    ? agent.schedule.repeat === 'interval'
      ? `每 ${agent.schedule.intervalMinutes || 60} 分钟自动发消息`
      : `${agent.schedule.repeat === 'weekdays' ? '工作日' : '每天'} ${agent.schedule.time} 自动发消息`
    : '未开启定时提醒';

  const isEmpty = session.messages.length === 0;
  const showLiveStage = isRunning || justFinished;

  return (
    <main className="chat">
      {errorBanner && <div className="chat__error">{errorBanner}</div>}

      <div className="chat__stream">
        <div className="chat__inner">
          {/* 专项角色顶部名片条 */}
          {isRole && agent && (
            <div className="chat__role-banner">
              <div className="chat__role-banner-left">
                <AgentAvatar
                  avatar={agent.avatar}
                  name={agent.name}
                  size="md"
                  state={liveAvatarState}
                  interactive
                />
                <div className="chat__role-banner-meta">
                  <div className="chat__role-banner-name-row">
                    <span className="chat__role-banner-name">{agent.name}</span>
                    {liveStateLabel && (
                      <span className={`chat__live-pill chat__live-pill--${liveAvatarState}`}>
                        {liveStateLabel}
                      </span>
                    )}
                  </div>
                  <div className="chat__role-banner-sub">
                    <span>{agent.tagline || '专职助手'}</span>
                    <span className="chat__role-banner-dot">·</span>
                    <span className="chat__role-banner-sched">
                      <Clock size={11} />
                      {scheduleLabel}
                    </span>
                  </div>
                </div>
              </div>
              <div className="chat__role-banner-actions">
                {onTriggerAgent && (
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={onTriggerAgent}
                    className="chat__role-btn chat__role-btn--primary"
                  >
                    <Play size={12} /> 立即试跑
                  </button>
                )}
                {onEditAgent && (
                  <button type="button" onClick={onEditAgent} className="chat__role-btn">
                    <Settings size={13} /> 配置
                  </button>
                )}
              </div>
            </div>
          )}

          {isEmpty ? (
            <div className="chat__empty">
              {isRole && agent ? (
                <>
                  <AssistantScene
                    avatar={agent.avatar}
                    name={agent.name}
                    state={liveSceneState}
                    size="lg"
                    interactive
                  />
                  <h1 className="chat__greeting">{agent.name}</h1>
                  <p className="chat__subtitle">
                    {liveStateLabel || agent.tagline || '这是一个专为单一任务定制的专项助手。'}
                  </p>
                  {onTriggerAgent && (
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={onTriggerAgent}
                      className="chat__role-cta"
                    >
                      <Play size={14} /> 立即试跑一次，看看它怎么给你发消息
                    </button>
                  )}
                </>
              ) : (
                <>
                  <AssistantScene
                    avatar="dabai"
                    name="大白"
                    state={liveSceneState}
                    size="lg"
                    interactive
                  />
                  <h1 className="chat__greeting">你好，今天想处理点什么？</h1>
                  <p className="chat__subtitle">
                    {liveStateLabel || '我是大白，你的主力个人助手，随时直接发消息。'}
                  </p>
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
                </>
              )}
            </div>
          ) : (
            <div className="chat__messages">
              {session.messages.map((msg, idx) => {
                if (msg.role === 'user') {
                  const tagNode =
                    msg.deliveryMode === 'steer' ? (
                      'Steer'
                    ) : msg.deliveryMode === 'follow_up' ? (
                      'Follow-up'
                    ) : msg.deliveryMode === 'scheduled' ? (
                      <>
                        <Clock size={11} /> 定时触发
                      </>
                    ) : null;
                  return (
                    <div key={msg.id} className="chat__row chat__row--user">
                      <div className="chat__user-bubble">
                        {tagNode && <span className="chat__tag">{tagNode}</span>}
                        {msg.content}
                      </div>
                    </div>
                  );
                }
                if (!msg.content && !msg.toolCalls?.length) return null;
                const streaming = isRunning && idx === session.messages.length - 1 && msg.content.length > 0;
                const isLatestAssistant = idx === lastAssistantIdx;
                const msgAvatarState: AgentAvatarState = isLatestAssistant
                  ? isRunning || justFinished
                    ? liveAvatarState
                    : 'idle'
                  : 'idle';
                return (
                  <div key={msg.id} className="chat__row chat__row--assistant">
                    <AssistantAvatar
                      agent={agent}
                      state={msgAvatarState}
                      animated={isLatestAssistant}
                    />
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

              {showLiveStage && (
                <div className={`chat__live-stage chat__live-stage--${liveSceneState}`}>
                  <AssistantScene
                    avatar={agent?.avatar ?? 'dabai'}
                    name={agent?.name ?? '大白'}
                    state={liveSceneState}
                    size="md"
                    interactive
                  />
                  <div className="chat__live-stage-info">
                    <div className="chat__live-stage-title">
                      <span>{agent?.name ?? '大白'}</span>
                      <span className="chat__live-stage-dot">·</span>
                      <span>{liveSceneCaption}</span>
                    </div>
                    <div className="chat__live-stage-sub">
                      {liveSceneState === 'reading'
                        ? '正在检索相关记忆与上下文线索'
                        : liveSceneState === 'celebrate'
                          ? '这一轮已经整理完成，随时可以继续追问'
                          : '运行中可随时在下方输入纠偏或排队下一条任务'}
                    </div>
                  </div>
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
              placeholder={
                isRunning
                  ? mode === 'steer'
                    ? '输入纠偏指令，本步后立刻生效...'
                    : '输入排队任务，本轮完成后执行...'
                  : isRole && agent
                    ? `给「${agent.name}」发消息...`
                    : '给大白发消息...'
              }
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
