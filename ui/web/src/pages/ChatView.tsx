import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowUp,
  Bot,
  Check,
  Clock,
  Copy,
  FileSpreadsheet,
  FileText,
  Flame,
  Hand,
  Mic,
  Monitor,
  Paperclip,
  Play,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type {
  AgentProfile,
  ApprovalRequest,
  Message,
  MessageAttachment,
  PromptAttachmentInput,
  PromptMode,
  ScreenLeaseState,
  SessionDetail,
  TaskItem,
} from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { MarkdownContent } from '../components/MarkdownContent';
import { ToolActivityGroup, type ActivityStep } from '../components/ToolActivityGroup';
import {
  ACCEPT_FILE_TYPES,
  MAX_PENDING_FILES,
  formatFileSize,
  prepareFileAttachment,
  toPromptAttachments,
  type PendingAttachment,
} from '../utils/attachments';
import './ChatView.scss';

const QUICK_PROMPTS = [
  { title: '沙箱跑一段代码', desc: '在零密钥隔离沙箱里执行 Python', prompt: '在沙箱里用 Python 算一下 2 的 100 次方，并输出当前沙箱环境和目录' },
  { title: '查询长期记忆', desc: '体验 OpenViking L0/L1/L2 按需读取', prompt: '翻一下你关于我的个人偏好和 Dabai 项目的长期记忆，简单告诉我你记住了什么' },
  { title: '查看项目结构', desc: '调用只读工具扫描当前目录', prompt: '帮我看看这个项目根目录下有哪些文件和文件夹' },
];

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface ChatViewProps {
  session: SessionDetail;
  agent?: AgentProfile | null;
  workerTask?: TaskItem | null;
  screenLease?: ScreenLeaseState | null;
  errorBanner?: string | null;
  onSend: (text: string, mode?: PromptMode, attachments?: PromptAttachmentInput[]) => void;
  onAbort: () => void;
  onPreemptScreen?: () => Promise<void>;
  onResumeScreen?: () => Promise<void>;
  onOpenTasks?: (taskId?: string) => void;
  onEditAgent?: () => void;
  onTriggerAgent?: () => void;
  onResolveApproval?: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
}

type RenderItem =
  | { kind: 'user'; message: Message }
  | {
      kind: 'assistant_turn';
      id: string;
      steps: ActivityStep[];
      finalMessage: Message | null;
      isLatest: boolean;
    };

/**
 * 将连续的工具调用步骤与紧随其后的最终回复聚合为单个助手回合，
 * 避免每调用一次工具就重复渲染一个头像与一整条工具框。
 */
function groupMessagesIntoTurns(messages: Message[]): RenderItem[] {
  const items: RenderItem[] = [];
  let currentTurn: { id: string; steps: ActivityStep[]; finalMessage: Message | null } | null = null;

  const flushTurn = () => {
    if (!currentTurn) return;
    if (currentTurn.steps.length > 0 || currentTurn.finalMessage?.content) {
      items.push({
        kind: 'assistant_turn',
        id: currentTurn.id,
        steps: currentTurn.steps,
        finalMessage: currentTurn.finalMessage,
        isLatest: false,
      });
    }
    currentTurn = null;
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      flushTurn();
      items.push({ kind: 'user', message: msg });
      continue;
    }

    const hasTools = Boolean(msg.toolCalls && msg.toolCalls.length > 0);
    const hasText = Boolean(msg.content && msg.content.trim());
    if (!hasTools && !hasText) continue;

    // 若上一个回合已经有独立的最终文本回复（例如定时助手连发多条独立消息），则新起一个回合
    if (currentTurn && currentTurn.finalMessage) {
      flushTurn();
    }

    if (!currentTurn) {
      currentTurn = { id: msg.id, steps: [], finalMessage: null };
    }

    if (hasTools && msg.toolCalls) {
      const thought = msg.content.trim() || undefined;
      msg.toolCalls.forEach((tool, idx) => {
        currentTurn!.steps.push({ tool, thought: idx === 0 ? thought : undefined });
      });
    } else if (hasText) {
      currentTurn.finalMessage = msg;
    }
  }

  flushTurn();

  const last = items[items.length - 1];
  if (last && last.kind === 'assistant_turn') {
    last.isLatest = true;
  }
  return items;
}

function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: ApprovalRequest;
  onResolve: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  const act = async (decision: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(decision);
    try {
      await onResolve(approval.id, decision);
    } finally {
      setBusy(null);
    }
  };

  const previewText =
    approval.toolName === 'write_workspace_file' && typeof approval.args.content === 'string'
      ? `目标路径：${String(approval.args.path ?? '')}\n模式：${approval.args.mode === 'append' ? '末尾追加' : '覆盖写入'}\n\n${approval.args.content.slice(0, 800)}${approval.args.content.length > 800 ? '\n…（仅预览前 800 字符）' : ''}`
      : JSON.stringify(approval.args, null, 2);

  return (
    <div className="chat__approval">
      <div className="chat__approval-head">
        <div className="chat__approval-title">
          <ShieldAlert size={15} />
          <span>需要你确认高危操作（{approval.riskTier}）</span>
        </div>
        <span className="chat__approval-hash" title={`参数 SHA-256 摘要：${approval.argsHash}`}>
          <code>{approval.toolName}</code>
          <span>#{approval.argsHash.slice(0, 8)}</span>
        </span>
      </div>
      <p className="chat__approval-summary">{approval.summary}</p>
      <pre className="chat__approval-args">{previewText}</pre>
      <div className="chat__approval-foot">
        <span className="chat__approval-note">仅对本次参数摘要生效，批准前会重新校验哈希与权限</span>
        <div className="chat__approval-actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void act('reject')}
            className="chat__approval-btn chat__approval-btn--reject"
          >
            <X size={13} /> {busy === 'reject' ? '处理中...' : '拒绝'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void act('approve')}
            className="chat__approval-btn chat__approval-btn--approve"
          >
            <Check size={13} /> {busy === 'approve' ? '执行中...' : '仅本次批准执行'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ScreenLeasePauseCard({
  lease,
  onResume,
  onCancel,
}: {
  lease: ScreenLeaseState | null;
  onResume: () => Promise<void>;
  onCancel: () => void;
}) {
  const [resuming, setResuming] = useState(false);

  const handleResume = async () => {
    if (resuming) return;
    setResuming(true);
    try {
      await onResume();
    } finally {
      setResuming(false);
    }
  };

  return (
    <div className="chat__lease-card">
      <div className="chat__lease-card-head">
        <div className="chat__lease-card-title">
          <Hand size={15} />
          <span>电脑操控已原子暂停</span>
        </div>
        {lease && lease.burnedScreenshots > 0 && (
          <span className="chat__lease-burn" title="每轮桌面截图在模型读取后即刻从内存销毁，不写数据库">
            <Flame size={12} /> 已用后即焚 {lease.burnedScreenshots} 张截图
          </span>
        )}
      </div>
      <p className="chat__lease-card-desc">
        {lease?.pauseReason || '检测到你接管了鼠标或键盘，大白已立即让出控制权，不会与你争抢焦点。'}
      </p>
      <div className="chat__lease-card-foot">
        <span className="chat__lease-card-note">
          你操作完后点击右侧按钮归还屏幕，或直接在下方输入新指令改口
        </span>
        <div className="chat__lease-card-actions">
          <button
            type="button"
            disabled={resuming}
            onClick={onCancel}
            className="chat__approval-btn chat__approval-btn--reject"
          >
            <X size={13} /> 结束任务
          </button>
          <button
            type="button"
            disabled={resuming}
            onClick={() => void handleResume()}
            className="chat__approval-btn chat__approval-btn--approve"
          >
            <Play size={13} /> {resuming ? '续跑中...' : '归还屏幕 · 继续执行'}
          </button>
        </div>
      </div>
    </div>
  );
}

function MessageAttachments({
  attachments,
  onOpenImage,
}: {
  attachments: MessageAttachment[];
  onOpenImage: (url: string, name: string) => void;
}) {
  return (
    <div className="chat__msg-atts">
      {attachments.map((att) =>
        att.kind === 'image' && att.dataUrl ? (
          <button
            key={att.id}
            type="button"
            className="chat__msg-img-btn"
            onClick={() => onOpenImage(att.dataUrl!, att.name)}
            title={`查看大图：${att.name}`}
          >
            <img src={att.dataUrl} alt={att.name} className="chat__msg-img" />
          </button>
        ) : (
          <div key={att.id} className="chat__msg-file">
            {att.kind === 'spreadsheet' ? <FileSpreadsheet size={14} /> : <FileText size={14} />}
            <div className="chat__msg-file-info">
              <span className="chat__msg-file-name">{att.name}</span>
              {att.meta && <span className="chat__msg-file-meta">{att.meta}</span>}
            </div>
          </div>
        ),
      )}
    </div>
  );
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
  workerTask,
  screenLease,
  errorBanner,
  onSend,
  onAbort,
  onPreemptScreen,
  onResumeScreen,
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
  const [isRecording, setIsRecording] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceBaseRef = useRef('');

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

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  const stopVoice = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setIsRecording(false);
  };

  const toggleVoice = () => {
    if (isRecording) {
      stopVoice();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      showTip('当前浏览器暂不支持语音输入，建议使用 Chrome、Edge 或 Safari');
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      voiceBaseRef.current = input;
      let committed = '';

      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const text = res[0]?.transcript ?? '';
          if (res.isFinal) committed += text;
          else interim += text;
        }
        const prefix = voiceBaseRef.current.trimEnd();
        const spoken = `${committed}${interim}`.trim();
        setInput(prefix && spoken ? `${prefix} ${spoken}` : prefix || spoken);
      };

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed') {
          showTip('未获得麦克风权限，请在浏览器地址栏允许麦克风访问');
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          showTip(`语音识别中断（${ev.error || '未知错误'}）`);
        }
        setIsRecording(false);
        recognitionRef.current = null;
      };

      rec.onend = () => {
        setIsRecording(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = rec;
      rec.start();
      setIsRecording(true);
    } catch {
      showTip('无法启动麦克风语音输入');
      setIsRecording(false);
    }
  };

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

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      const hasPlainText = Boolean(e.clipboardData?.getData('text/plain')?.trim());
      if (!hasPlainText) e.preventDefault();
      void addFiles(files);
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
          {/* Super-Agent 后台 Worker 任务条 */}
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

          {/* 专项角色顶部名片条 */}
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
                  <div className="chat__hero-wrap">
                    <img src="/avatar.jpg" alt="Dabai" className="chat__hero-avatar" />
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

          {isLeaseActiveHere && onPreemptScreen && (
            <div className="chat__lease-strip">
              <div className="chat__lease-strip-left">
                <span className="chat__lease-dot" />
                <Monitor size={13} />
                <span>大白正在操控桌面 · 动鼠标/键盘将自动原子暂停</span>
                {screenLease && screenLease.burnedScreenshots > 0 && (
                  <span className="chat__lease-strip-burn">
                    <Flame size={11} /> 即焚 {screenLease.burnedScreenshots} 张
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void onPreemptScreen()}
                className="chat__lease-strip-btn"
              >
                <Hand size={12} /> 立即接管
              </button>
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

          <div className="chat__composer-shell">
            {pendingFiles.length > 0 && (
              <div className="chat__pending-atts">
                {pendingFiles.map((file) => (
                  <div
                    key={file.id}
                    className={`chat__pending-item ${file.isImage ? 'chat__pending-item--img' : ''}`}
                  >
                    {file.isImage && file.previewUrl ? (
                      <img src={file.previewUrl} alt={file.name} className="chat__pending-thumb" />
                    ) : (
                      <>
                        {/\.(xlsx|xls|csv|tsv)$/i.test(file.name) ? (
                          <FileSpreadsheet size={14} />
                        ) : (
                          <FileText size={14} />
                        )}
                        <div className="chat__pending-meta">
                          <span className="chat__pending-name">{file.name}</span>
                          <span className="chat__pending-size">{formatFileSize(file.size)}</span>
                        </div>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setPendingFiles((prev) => prev.filter((p) => p.id !== file.id))}
                      className="chat__pending-remove"
                      aria-label={`移除 ${file.name}`}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="chat__composer">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPT_FILE_TYPES}
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) void addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={Boolean(pendingApproval) || pendingFiles.length >= MAX_PENDING_FILES}
                onClick={() => fileInputRef.current?.click()}
                className="chat__icon-btn"
                title="上传截图、PDF、表格或文档（也支持直接粘贴/拖入）"
                aria-label="添加附件"
              >
                <Paperclip size={17} />
              </button>

              <textarea
                ref={inputRef}
                rows={1}
                disabled={Boolean(pendingApproval)}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={onKeyDown}
                placeholder={
                  pendingApproval
                    ? '请先确认上方待审批的高危操作...'
                    : isRecording
                      ? '正在聆听语音，说完可再次点击麦克风或直接发送...'
                      : isRunning
                        ? mode === 'steer'
                          ? '输入纠偏指令，本步后立刻生效...'
                          : '输入排队任务，本轮完成后执行...'
                        : isRole && agent
                          ? `给「${agent.name}」发消息，或粘贴截图/文件...`
                          : '给大白发消息，可直接粘贴截图、拖入 PDF/表格，或点击右侧语音...'
                }
                className="chat__input"
              />

              <button
                type="button"
                disabled={Boolean(pendingApproval)}
                onClick={toggleVoice}
                className={`chat__icon-btn chat__mic ${isRecording ? 'is-recording' : ''}`}
                title={isRecording ? '点击结束语音输入' : '语音输入（支持中文实时转写）'}
                aria-label={isRecording ? '结束语音输入' : '开始语音输入'}
              >
                {isRecording ? (
                  <span className="chat__voice-wave" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                ) : (
                  <Mic size={17} />
                )}
              </button>

              {isRunning && (
                <button type="button" onClick={onAbort} className="chat__stop" title="停止生成">
                  <Square size={13} fill="currentColor" />
                </button>
              )}
              <button
                type="button"
                disabled={(!input.trim() && pendingFiles.length === 0) || Boolean(pendingApproval)}
                onClick={() => submit(input)}
                className="chat__send"
                title="发送"
              >
                <ArrowUp size={17} strokeWidth={2.25} />
              </button>
            </div>
          </div>
          <div className="chat__hint">
            Enter 发送 · Shift + Enter 换行 · 支持粘贴/拖入截图、PDF、Excel/CSV 与语音输入
          </div>
        </div>
      </div>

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
