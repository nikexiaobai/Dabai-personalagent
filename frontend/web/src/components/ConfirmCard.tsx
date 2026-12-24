import type { ConfirmRequestEvent } from '../api/client';

interface ConfirmCardProps {
  request: ConfirmRequestEvent;
  onDecision: (approved: boolean) => void;
}

export function ConfirmCard({ request, onDecision }: ConfirmCardProps) {
  return (
    <div className="confirm-card" role="alertdialog" aria-label="工具执行确认">
      <div className="confirm-head">
        <span className="confirm-pill">需要人工确认</span>
        <code className="confirm-tool">{request.tool}</code>
      </div>
      <pre className="confirm-args">{JSON.stringify(request.args, null, 2)}</pre>
      <div className="confirm-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onDecision(true)}
        >
          允许执行
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => onDecision(false)}
        >
          拒绝
        </button>
        <span className="confirm-hint">
          {Math.round(request.timeoutMs / 1000)} 秒未操作自动拒绝
        </span>
      </div>
    </div>
  );
}
