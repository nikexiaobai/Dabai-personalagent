import { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalRequest } from '@dabai/shared';

export function ApprovalCard({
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
