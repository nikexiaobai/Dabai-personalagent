import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_RAW_BYTES,
  type PromptAttachmentInput,
} from '@dabai/shared';

export const MAX_PENDING_FILES = MAX_ATTACHMENTS_PER_MESSAGE;
export const MAX_RAW_FILE_BYTES = MAX_ATTACHMENT_RAW_BYTES;
export const ACCEPT_FILE_TYPES =
  'image/*,.pdf,.txt,.md,.markdown,.csv,.tsv,.xlsx,.xls,.docx,.json,.yaml,.yml,.ts,.tsx,.js,.jsx,.py,.go,.sql,.log,.html,.xml';

export interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  previewUrl?: string;
  dataBase64: string;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function stripPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

async function compressImageIfNeeded(
  file: File,
): Promise<{ dataUrl: string; mimeType: string; size: number }> {
  const rawUrl = await readAsDataUrl(file);
  const mime = file.type || 'image/png';
  // GIF 保留原图，小图（<= 900KB）直接原样透传保证文字截图清晰
  if (mime === 'image/gif' || file.size <= 900 * 1024) {
    return { dataUrl: rawUrl, mimeType: mime, size: file.size };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ dataUrl: rawUrl, mimeType: mime, size: file.size });
        return;
      }
      // JPEG 不含透明通道，先铺白底避免透明 PNG 截图或图表被压成纯黑底色
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const outMime = 'image/jpeg';
      const outUrl = canvas.toDataURL(outMime, 0.86);
      const approxBytes = Math.round((stripPrefix(outUrl).length * 3) / 4);
      if (approxBytes < file.size) {
        resolve({ dataUrl: outUrl, mimeType: outMime, size: approxBytes });
      } else {
        resolve({ dataUrl: rawUrl, mimeType: mime, size: file.size });
      }
    };
    img.onerror = () => resolve({ dataUrl: rawUrl, mimeType: mime, size: file.size });
    img.src = rawUrl;
  });
}

export async function prepareFileAttachment(file: File): Promise<PendingAttachment> {
  const isImage = file.type.startsWith('image/');
  if (!isImage && file.size > MAX_RAW_FILE_BYTES) {
    throw new Error(`「${file.name}」超过 8MB 上限`);
  }
  if (isImage && file.size > 20 * 1024 * 1024) {
    throw new Error(`图片「${file.name}」过大（超过 20MB）`);
  }

  const name =
    file.name?.trim() ||
    (isImage ? `截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png` : '未命名文件');

  if (isImage) {
    const compressed = await compressImageIfNeeded(file);
    if (compressed.size > MAX_RAW_FILE_BYTES) {
      throw new Error(`图片「${name}」压缩后仍超过 8MB 上限`);
    }
    return {
      id: `p-${crypto.randomUUID().slice(0, 8)}`,
      name,
      mimeType: compressed.mimeType,
      size: compressed.size,
      isImage: true,
      previewUrl: compressed.dataUrl,
      dataBase64: stripPrefix(compressed.dataUrl),
    };
  }

  const dataUrl = await readAsDataUrl(file);
  return {
    id: `p-${crypto.randomUUID().slice(0, 8)}`,
    name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    isImage: false,
    dataBase64: stripPrefix(dataUrl),
  };
}

export function toPromptAttachments(items: PendingAttachment[]): PromptAttachmentInput[] {
  return items.map((item) => ({
    name: item.name,
    mimeType: item.mimeType,
    base64: item.dataBase64,
  }));
}
