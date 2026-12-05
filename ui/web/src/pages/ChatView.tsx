import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  ArrowLeft,
  Bot,
  Camera,
  Check,
  Clock,
  Copy,
  ImagePlus,
  Paperclip,
  Play,
  RotateCcw,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import {
  isCustomAvatarImage,
  type AgentProfile,
  type PromptAttachmentInput,
  type PromptMode,
  type ScreenLeaseState,
  type SessionDetail,
  type TaskItem,
} from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { ApprovalCard } from '../components/chat/ApprovalCard';
import { ChatComposer } from '../components/chat/ChatComposer';
import { MessageAttachments } from '../components/chat/MessageAttachments';
import { ScreenLeasePauseCard } from '../components/chat/ScreenLeasePauseCard';
import { MarkdownContent } from '../components/MarkdownContent';
import { ToolActivityGroup } from '../components/ToolActivityGroup';
import { useSpeechInput } from '../hooks/useSpeechInput';
import {
  MAX_PENDING_FILES,
  prepareFileAttachment,
  toPromptAttachments,
  type PendingAttachment,
} from '../utils/attachments';
import { compressAvatarImage, resolveDabaiAvatarSrc } from '../utils/avatar';
import { groupMessagesIntoTurns } from '../utils/groupTurns';
import './ChatView.scss';

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在零密钥隔离沙箱里执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前沙箱环境和目录' },
  { title: '查询长期记忆', desc: '体验 OpenViking L0/L1/L2 按需读取', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '调用只读工具扫描当前目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

interface ChatViewProps {
  session: SessionDetail;
  agent?: AgentProfile | null;
  dabaiAvatar?: string;
  workerTask?: TaskItem | null;
  screenLease?: ScreenLeaseState | null;
  errorBanner?: string | null;
  onSend: (text: string, mode?: PromptMode, attachments?: PromptAttachmentInput[]) => void;
  onAbort: () => void;
  onPreemptScreen?: () => Promise<void>;
  onResumeScreen?: () => Promise<void>;
  onChangeDabaiAvatar?: (avatar: string) => Promise<void>;
  onOpenTasks?: (taskId?: string) => void;
  onEditAgent?: () => void;
  onTriggerAgent?: () => void;
  onResolveApproval?: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
}

function AssistantAvatar({ agent }: { agent?: AgentProfile | null }) {
  return (
    <AgentAvatar
      avatar={agent?.avatar ?? 'dabai'}
      name={agent?.name ?? '大白'}
      size="sm"
      rounded
      className="chat__msg-avatar"
    />
  );
}

export function ChatView({
  session,
  agent,
  dabaiAvatar,
  workerTask,
  screenLease,
  errorBanner,
  onSend,
  onAbort,
  onPreemptScreen,
  onResumeScreen,
  onChangeDabaiAvatar,
  onOpenTasks,
  onEditAgent,
  onTriggerAgent,
  onResolveApproval,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<PromptMode>('steer');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const [localTip, setLocalTip] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const [heroAvatarMenuOpen, setHeroAvatarMenuOpen] = useState(false);
  const [avatarSaving, setAvatarSaving] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const heroAvatarWrapRef = useRef<HTMLDivElement>(null);
  const heroAvatarInputRef = useRef<HTMLInputElement>(null);

  const effectiveDabaiAvatar = agent?.isDefault ? agent.avatar : dabaiAvatar;
  const hasCustomDabaiAvatar = isCustomAvatarImage(effectiveDabaiAvatar);
  const dabaiAvatarSrc = resolveDabaiAvatarSrc(effectiveDabaiAvatar);

  useEffect(() => {
    if (!heroAvatarMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!heroAvatarWrapRef.current?.contains(e.target as Node)) {
        setHeroAvatarMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [heroAvatarMenuOpen]);

  const handleHeroAvatarClick = () => {
    if (!onChangeDabaiAvatar || avatarSaving) return;
    if (hasCustomDabaiAvatar) {
      setHeroAvatarMenuOpen((v) => !v);
    } else {
      heroAvatarInputRef.current?.click();
    }
  };

  const handleHeroAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onChangeDabaiAvatar) return;
    setHeroAvatarMenuOpen(false);
    setAvatarSaving(true);
    try {
      const dataUrl = await compressAvatarImage(file);
      await onChangeDabaiAvatar(dataUrl);
      showTip('已更新大白头像');
    } catch (err) {
      showTip(err instanceof Error ? err.message : '更换头像失败');
    } finally {
      setAvatarSaving(false);
    }
  };

  const handleResetDabaiAvatar = async () => {
    if (!onChangeDabaiAvatar || avatarSaving) return;
    setHeroAvatarMenuOpen(false);
    setAvatarSaving(true);
    try {
      await onChangeDabaiAvatar('dabai');
      showTip('已恢复大白默认头像');
    } catch (err) {
      showTip(err instanceof Error ? err.message : '恢复默认头像失败');
    } finally {
      setAvatarSaving(false);
    }
  };

  const isRole = Boolean(agent && !agent.isDefault);
  const isRunning = session.status === 'running';
  const pendingApproval = session.pendingApproval ?? null;
  const isLeasePausedHere =
    session.status === 'waiting_screen_lease' ||
    Boolean(screenLease?.pausedByHuman && screenLease.holderSessionId === session.id);
  const isLeaseActiveHere = Boolean(
    screenLease?.active && !screenLease.pausedByHuman && screenLease.holderSessionId === session.id,
  );
  const lastMsg = session.messages[session.messages.length - 1];

  const showTip = (msg: string) => {
    setLocalTip(msg);
    setTimeout(() => setLocalTip((cur) => (cur === msg ? null : cur)), 4000);
  };

  const { isRecording, stopVoice, toggleVoice } = useSpeechInput({
    getCurrentText: () => input,
    onTextChange: setInput,
    onTip: showTip,
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    session.messages.length,
    lastMsg?.content,
    lastMsg?.toolCalls?.length,
    isRunning,
    pendingApproval?.id,
    isLeasePausedHere,
  ]);

  const addFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const remaining = MAX_PENDING_FILES - pendingFiles.length;
    if (remaining <= 0) {
      showTip(`单条消息最多附带 ${MAX_PENDING_FILES} 个文件`);
      return;
    }

    const picked = incoming.slice(0, remaining);
    if (incoming.length > remaining) {
      showTip(`超出上限，已自动添加前 ${remaining} 个文件`);
    }

    const prepared: PendingAttachment[] = [];
    for (const f of picked) {
      try {
        prepared.push(await prepareFileAttachment(f));
      } catch (e) {
        showTip(e instanceof Error ? e.message : `无法添加「${f.name}」`);
      }
    }
    if (prepared.length > 0) {
      setPendingFiles((prev) => [...prev, ...prepared].slice(0, MAX_PENDING_FILES));
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const submit = (text: string) => {
    if ((!text.trim() && pendingFiles.length === 0) || pendingApproval) return;
    if (isRecording) stopVoice();
    const atts = pendingFiles.length > 0 ? toPromptAttachments(pendingFiles) : undefined;
    onSend(text, isRunning ? mode : undefined, atts);
    setInput('');
    setPendingFiles([]);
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
  const renderItems = useMemo(() => groupMessagesIntoTurns(session.messages), [session.messages]);
  const lastRender = renderItems[renderItems.length - 1];
  const hasActiveLatestTurn = Boolean(
    isRunning &&
      lastRender?.kind === 'assistant_turn' &&
      (lastRender.steps.length > 0 || Boolean(lastRender.finalMessage?.content)),
  );
  const showThinking = isRunning && !hasActiveLatestTurn;

  return (
    <main
      className={`chat ${isDragging ? 'is-dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="chat__dropzone">
          <div className="chat__dropzone-card">
            <Paperclip size={22} />
            <div>松开即可添加截图、PDF、表格或文档</div>
            <span>单条最多 {MAX_PENDING_FILES} 个文件，单文件上限 8MB</span>
          </div>
        </div>
      )}

      {(errorBanner || localTip) && <div className="chat__error">{localTip || errorBanner}</div>}

      <div className="chat__stream">
        <div className="chat__inner">
          {(session.isWorker || workerTask) && (
            <div className="chat__worker-banner">
              <div className="chat__worker-banner-left">
                <span className="chat__worker-badge">
                  <Bot size={12} /> 后台 Worker
                </span>
                <span className="chat__worker-title">
                  {workerTask?.title || session.title}
                </span>
              </div>
              {onOpenTasks && (
                <button
                  type="button"
                  onClick={() => onOpenTasks(workerTask?.id)}
                  className="chat__role-btn"
                >
                  <ArrowLeft size={12} /> 返回任务控制台
                </button>
              )}
            </div>
          )}

          {isRole && agent && (
            <div className="chat__role-banner">
              <div className="chat__role-banner-left">
                <AgentAvatar avatar={agent.avatar} name={agent.name} size="md" />
                <div className="chat__role-banner-meta">
                  <div className="chat__role-banner-name">{agent.name}</div>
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
                  <AgentAvatar avatar={agent.avatar} name={agent.name} size="xl" />
                  <h1 className="chat__greeting">{agent.name}</h1>
                  <p className="chat__subtitle">
                    {agent.tagline || '这是一个专为单一任务定制的专项助手。'}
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
                  <div className="chat__hero-box" ref={heroAvatarWrapRef}>
                    <button
                      type="button"
                      onClick={handleHeroAvatarClick}
                      disabled={!onChangeDabaiAvatar || avatarSaving}
                      className={`chat__hero-wrap chat__hero-btn${heroAvatarMenuOpen ? ' is-open' : ''}${avatarSaving ? ' is-saving' : ''}`}
                      title={hasCustomDabaiAvatar ? '点击更换或恢复大白头像' : '点击更换大白头像'}
                      aria-label="更换大白头像"
                      aria-haspopup={hasCustomDabaiAvatar ? 'menu' : undefined}
                      aria-expanded={hasCustomDabaiAvatar ? heroAvatarMenuOpen : undefined}
                    >
                      <span className="chat__hero-media">
                        <img src={dabaiAvatarSrc} alt="Dabai" className="chat__hero-avatar" />
                        {onChangeDabaiAvatar && (
                          <span className="chat__hero-edit" aria-hidden="true">
                            <Camera size={12} />
                            <span>换头像</span>
                          </span>
                        )}
                      </span>
                    </button>
                    {heroAvatarMenuOpen && (
                      <div className="chat__hero-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className="chat__hero-menu-item"
                          onClick={() => {
                            setHeroAvatarMenuOpen(false);
                            heroAvatarInputRef.current?.click();
                          }}
                        >
                          <ImagePlus size={13} />
                          <span>更换新头像</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="chat__hero-menu-item"
                          onClick={() => void handleResetDabaiAvatar()}
                        >
                          <RotateCcw size={13} />
                          <span>恢复默认头像</span>
                        </button>
                      </div>
                    )}
                    <input
                      ref={heroAvatarInputRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => void handleHeroAvatarFileChange(e)}
                    />
                  </div>
                  <h1 className="chat__greeting">你好，今天想处理点什么？</h1>
                  <p className="chat__subtitle">我是大白，你的主力个人助手，随时直接发消息。</p>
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
              {renderItems.map((item) => {
                if (item.kind === 'user') {
                  const msg = item.message;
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
                        {msg.attachments && msg.attachments.length > 0 && (
                          <MessageAttachments
                            attachments={msg.attachments}
                            onOpenImage={(url, name) => setLightbox({ url, name })}
                          />
                        )}
                        {msg.content}
                      </div>
                    </div>
                  );
                }

                const turnRunning = isRunning && item.isLatest;
                const finalMsg = item.finalMessage;
                const streaming = Boolean(turnRunning && finalMsg && finalMsg.content.length > 0);
                const hasAwaiting = item.steps.some((s) => s.tool.status === 'awaiting_approval');
                const showIncompleteHint =
                  !turnRunning && !finalMsg?.content && item.steps.length > 0 && !hasAwaiting;
                const lastThought = showIncompleteHint
                  ? [...item.steps].reverse().find((s) => s.thought)?.thought
                  : undefined;

                return (
                  <div key={item.id} className="chat__row chat__row--assistant">
                    <AssistantAvatar agent={agent} />
                    <div className="chat__body">
                      {item.steps.length > 0 && (
                        <ToolActivityGroup
                          steps={item.steps}
                          isTurnRunning={turnRunning && !finalMsg?.content}
                          hasFinalReply={Boolean(finalMsg?.content) || hasAwaiting}
                        />
                      )}
                      {finalMsg?.content && (
                        <MarkdownContent content={finalMsg.content} streaming={streaming} />
                      )}
                      {showIncompleteHint && (
                        <div className="chat__incomplete">
                          {lastThought && <p className="chat__incomplete-thought">{lastThought}</p>}
                          <div className="chat__incomplete-foot">
                            <span>本轮操作在此处暂停，暂未生成最终结论。</span>
                            {item.isLatest && !isRunning && !pendingApproval && (
                              <button
                                type="button"
                                onClick={() => onSend('继续')}
                                className="chat__incomplete-btn"
                              >
                                <Play size={11} /> 继续执行
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      {!streaming && finalMsg?.content && (
                        <div className="chat__actions">
                          <button
                            type="button"
                            onClick={() => copyText(finalMsg.id, finalMsg.content)}
                            className="chat__copy"
                          >
                            {copiedId === finalMsg.id ? <><Check size={13} /> 已复制</> : <><Copy size={13} /> 复制</>}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {pendingApproval && onResolveApproval && (
                <ApprovalCard approval={pendingApproval} onResolve={onResolveApproval} />
              )}

              {isLeasePausedHere && onResumeScreen && (
                <ScreenLeasePauseCard
                  lease={screenLease ?? null}
                  onResume={onResumeScreen}
                  onCancel={onAbort}
                />
              )}

              {showThinking && (
                <div className="chat__row chat__row--assistant">
                  <AssistantAvatar agent={agent} />
                  <div className="chat__thinking"><span /><span /><span /></div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      <ChatComposer
        input={input}
        mode={mode}
        queue={session.queue}
        pendingFiles={pendingFiles}
        isRunning={isRunning}
        isRecording={isRecording}
        hasPendingApproval={Boolean(pendingApproval)}
        isLeaseActiveHere={isLeaseActiveHere}
        screenLease={screenLease}
        isRole={isRole}
        agent={agent}
        onInputChange={setInput}
        onModeChange={setMode}
        onAddFiles={(files) => void addFiles(files)}
        onRemoveFile={(fileId) => setPendingFiles((prev) => prev.filter((p) => p.id !== fileId))}
        onToggleVoice={toggleVoice}
        onSubmit={submit}
        onAbort={onAbort}
        onPreemptScreen={onPreemptScreen}
      />

      {lightbox && (
        <div className="chat__lightbox" onClick={() => setLightbox(null)}>
          <div className="chat__lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="chat__lightbox-close"
              onClick={() => setLightbox(null)}
              aria-label="关闭大图"
            >
              <X size={18} />
            </button>
            <img src={lightbox.url} alt={lightbox.name} className="chat__lightbox-img" />
            <div className="chat__lightbox-caption">{lightbox.name}</div>
          </div>
        </div>
      )}
    </main>
  );
}
