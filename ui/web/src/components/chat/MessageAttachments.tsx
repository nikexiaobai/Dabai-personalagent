import { FileSpreadsheet, FileText } from 'lucide-react';
import type { MessageAttachment } from '@dabai/shared';

export function MessageAttachments({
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
