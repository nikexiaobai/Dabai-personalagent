import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  FileSpreadsheet,
  FileText,
  Flame,
  Hand,
  Mic,
  Monitor,
  Paperclip,
  Square,
  X,
} from 'lucide-react';
import type { AgentProfile, PromptMode, QueuedPrompt, ScreenLeaseState } from '@dabai/shared';
import {
  ACCEPT_FILE_TYPES,
  MAX_PENDING_FILES,
  formatFileSize,
  type PendingAttachment,
} from '../../utils/attachments';

interface ChatComposerProps {
  input: string;
  mode: PromptMode;
  queue: QueuedPrompt[];
  pendingFiles: PendingAttachment[];
  isRunning: boolean;
  isRecording: boolean;
  hasPendingApproval: boolean;
  isLeaseActiveHere: boolean;
  screenLease?: ScreenLeaseState | null;
  isRole: boolean;
  agent?: AgentProfile | null;
  onInputChange: (next: string) => void;
  onModeChange: (next: PromptMode) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveFile: (fileId: string) => void;
  onToggleVoice: () => void;
  onSubmit: (text: string) => void;
  onAbort: () => void;
  onPreemptScreen?: () => Promise<void>;
}

export function ChatComposer({
  input,
  mode,
  queue,
  pendingFiles,
  isRunning,
  isRecording,
  hasPendingApproval,
  isLeaseActiveHere,
  screenLease,
  isRole,
  agent,
  onInputChange,
  onModeChange,
  onAddFiles,
  onRemoveFile,
  onToggleVoice,
  onSubmit,
  onAbort,
  onPreemptScreen,
}: ChatComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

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
      onAddFiles(files);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSubmit(input);
    }
  };

  return (
    <div className="chat__footer">
      <div className="chat__inner">
        {queue.length > 0 && (
          <div className="chat__queue">
            {queue.map((q) => (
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
              <button type="button" onClick={() => onModeChange('steer')} className={mode === 'steer' ? 'is-active' : ''}>
                纠偏 Steer
              </button>
              <button type="button" onClick={() => onModeChange('follow_up')} className={mode === 'follow_up' ? 'is-active' : ''}>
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
                    onClick={() => onRemoveFile(file.id)}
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
                if (e.target.files?.length) onAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={hasPendingApproval || pendingFiles.length >= MAX_PENDING_FILES}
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
              disabled={hasPendingApproval}
              value={input}
              onChange={(e) => onInputChange(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={onKeyDown}
              placeholder={
                hasPendingApproval
                  ? '请先确认上方待审批的高危操作...'
                  : isRecording
                    ? '正在聆听语音，说完可再次点击麦克风或直接发送...'
                    : isRunning
                      ? mode === 'steer'
                        ? '输入纠偏指令，本步后立刻生效...'
                        : '输入排队任务，本轮完成后执行...'
                      : isRole && agent
                        ? `给「${agent.name}」发消息，或粘贴截图/文件...`
                        : `给${agent?.name?.trim() || '大白'}发消息，可直接粘贴截图、拖入 PDF/表格，或点击右侧语音...`
              }
              className="chat__input"
            />

            <button
              type="button"
              disabled={hasPendingApproval}
              onClick={onToggleVoice}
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
              disabled={(!input.trim() && pendingFiles.length === 0) || hasPendingApproval}
              onClick={() => onSubmit(input)}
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
  );
}
