import { X } from 'lucide-react';
import { AgentAvatar } from './AgentAvatar';

export interface ToastNotice {
  id: string;
  avatar: string;
  agentName: string;
  preview: string;
  sessionId: string;
}

export function ToastBanner({
  toast,
  onOpen,
  onDismiss,
}: {
  toast: ToastNotice;
  onOpen: (sessionId: string) => void;
  onDismiss: () => void;
}) {
  return (
    <div className="app__toast" onClick={() => onOpen(toast.sessionId)}>
      <AgentAvatar avatar={toast.avatar} name={toast.agentName} size="sm" />
      <div className="app__toast-body">
        <div className="app__toast-title">{toast.agentName}</div>
        <div className="app__toast-preview">{toast.preview}</div>
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
        className="app__toast-close"
        aria-label="关闭提醒"
      >
        <X size={14} />
      </button>
    </div>
  );
}
