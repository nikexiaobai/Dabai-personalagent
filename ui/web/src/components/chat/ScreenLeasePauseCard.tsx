import { useState } from 'react';
import { Flame, Hand, Play, X } from 'lucide-react';
import type { ScreenLeaseState } from '@dabai/shared';

export function ScreenLeasePauseCard({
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
