import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  MAX_ATTACHMENT_RAW_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  type MessageAttachment,
  type PromptAttachmentInput,
} from '@dabai/shared';
import { extractText } from 'unpdf';
import * as XLSX from 'xlsx';

const execFileAsync = promisify(execFile);

export { MAX_ATTACHMENT_RAW_BYTES, MAX_ATTACHMENTS_PER_MESSAGE };
export const MAX_EXTRACTED_TEXT_CHARS = 80_000;

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.sh',
  '.zsh',
  '.sql',
  '.log',
  '.ini',
  '.toml',
  '.env',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clipExtracted(text: string, maxChars = MAX_EXTRACTED_TEXT_CHARS): string {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}\n…（内容较长已截取前 ${maxChars} 字，原长 ${clean.length} 字）`;
}

function stripDataUrlPrefix(raw: string): { mimeFromPrefix?: string; base64: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (match) {
    return { mimeFromPrefix: match[1].toLowerCase(), base64: match[2].replace(/\s+/g, '') };
  }
  return { base64: trimmed.replace(/\s+/g, '') };
}

function normalizeMime(inputMime: string | undefined, ext: string, prefixMime?: string): string {
  const candidate = (inputMime || prefixMime || '').trim().toLowerCase();
  if (candidate && candidate !== 'application/octet-stream') return candidate;
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.tsv') return 'text/tab-separated-values';
  if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (TEXT_EXTENSIONS.has(ext)) return 'text/plain';
  return candidate || 'application/octet-stream';
}

async function extractDocxText(buffer: Buffer, fileName: string): Promise<string> {
  if (process.platform !== 'darwin') {
    return `（当前环境暂不支持自动解析 ${fileName} 的 Word 正文，建议另存为 PDF 或 Markdown）`;
  }
  const dir = mkdtempSync(join(tmpdir(), 'dabai-docx-'));
  const tmpFile = join(dir, 'input.docx');
  try {
    writeFileSync(tmpFile, buffer);
    const { stdout } = await execFileAsync('textutil', ['-convert', 'txt', '-stdout', tmpFile], {
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout.trim() || '（Word 文档正文为空）';
  } catch {
    return `（解析 ${fileName} 失败，建议另存为 PDF 或纯文本后重试）`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseSpreadsheet(buffer: Buffer, ext: string): { text: string; meta: string } {
  if (ext === '.csv' || ext === '.tsv') {
    const raw = buffer.toString('utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return {
      text: clipExtracted(raw),
      meta: `${lines.length} 行表格`,
    };
  }

  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetNames = wb.SheetNames.slice(0, 6);
  const parts: string[] = [];
  let totalRows = 0;

  for (const sheetName of sheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false }).trim();
    if (!csv) continue;
    const rowCount = csv.split(/\r?\n/).length;
    totalRows += rowCount;
    parts.push(`### 工作表：${sheetName}（${rowCount} 行）\n${csv}`);
  }

  const omitted = wb.SheetNames.length - sheetNames.length;
  if (omitted > 0) {
    parts.push(`（其余 ${omitted} 个工作表已省略）`);
  }

  return {
    text: clipExtracted(parts.join('\n\n') || '（表格文件为空）'),
    meta: `${wb.SheetNames.length} 个工作表 · ${totalRows} 行`,
  };
}

async function parseSingleAttachment(input: PromptAttachmentInput): Promise<MessageAttachment> {
  const name = (input.name || '未命名文件').trim().slice(0, 120) || '未命名文件';
  const ext = extname(name).toLowerCase();
  const { mimeFromPrefix, base64 } = stripDataUrlPrefix(input.base64 || '');
  if (!base64) {
    throw new Error(`附件「${name}」内容为空`);
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) {
    throw new Error(`附件「${name}」解码失败`);
  }
  if (buffer.length > MAX_ATTACHMENT_RAW_BYTES) {
    throw new Error(`附件「${name}」超过单文件 8MB 大小上限`);
  }

  const mimeType = normalizeMime(input.mimeType, ext, mimeFromPrefix);
  const id = `att-${randomUUID().slice(0, 8)}`;

  // 1. 图片（直接透传视觉模型）
  if (ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return {
      id,
      name,
      mimeType,
      size: buffer.length,
      kind: 'image',
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
      meta: formatBytes(buffer.length),
    };
  }

  // 2. PDF
  if (mimeType === 'application/pdf' || ext === '.pdf') {
    try {
      const { totalPages, text } = await extractText(new Uint8Array(buffer), { mergePages: true });
      const merged = Array.isArray(text) ? text.join('\n\n') : String(text ?? '');
      const clean = merged.trim();
      return {
        id,
        name,
        mimeType: 'application/pdf',
        size: buffer.length,
        kind: 'pdf',
        extractedText: clean
          ? clipExtracted(clean)
          : '（此 PDF 暂无可提取文本，可能是纯扫描件或图片页；可直接截图粘贴给我看）',
        meta: `${totalPages} 页 PDF · ${formatBytes(buffer.length)}`,
      };
    } catch {
      throw new Error(`PDF「${name}」解析失败，请确认文件未损坏或未加密`);
    }
  }

  // 3. 表格（XLSX / XLS / CSV / TSV）
  if (
    ext === '.xlsx' ||
    ext === '.xls' ||
    ext === '.csv' ||
    ext === '.tsv' ||
    mimeType === 'text/csv' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'application/vnd.ms-excel'
  ) {
    try {
      const parsed = parseSpreadsheet(buffer, ext || (mimeType === 'text/csv' ? '.csv' : '.xlsx'));
      return {
        id,
        name,
        mimeType,
        size: buffer.length,
        kind: 'spreadsheet',
        extractedText: parsed.text,
        meta: `${parsed.meta} · ${formatBytes(buffer.length)}`,
      };
    } catch {
      throw new Error(`表格「${name}」解析失败`);
    }
  }

  // 4. Word (.docx)
  if (
    ext === '.docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const text = await extractDocxText(buffer, name);
    return {
      id,
      name,
      mimeType,
      size: buffer.length,
      kind: 'document',
      extractedText: clipExtracted(text),
      meta: `Word 文档 · ${formatBytes(buffer.length)}`,
    };
  }

  // 5. 纯文本 / 代码 / Markdown / JSON
  if (mimeType.startsWith('text/') || mimeType === 'application/json' || TEXT_EXTENSIONS.has(ext)) {
    const raw = buffer.toString('utf8');
    return {
      id,
      name,
      mimeType,
      size: buffer.length,
      kind: 'document',
      extractedText: clipExtracted(raw || '（空文本文件）'),
      meta: `${raw.length} 字 · ${formatBytes(buffer.length)}`,
    };
  }

  throw new Error(
    `暂不支持解析「${name}」（支持截图/图片、PDF、Excel/CSV 表格、Word .docx 及常见文本/代码文件）`,
  );
}

export async function parsePromptAttachments(
  inputs?: PromptAttachmentInput[],
): Promise<MessageAttachment[]> {
  if (!inputs || inputs.length === 0) return [];
  if (inputs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`单条消息最多附带 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`);
  }
  const parsed: MessageAttachment[] = [];
  for (const item of inputs) {
    parsed.push(await parseSingleAttachment(item));
  }
  return parsed;
}

export function buildDefaultPromptForAttachments(attachments: MessageAttachment[]): string {
  if (attachments.length === 0) return '';
  if (attachments.every((a) => a.kind === 'image')) {
    return attachments.length === 1 ? '帮我看看这张图片' : `帮我看看这 ${attachments.length} 张图片`;
  }
  if (attachments.length === 1) {
    return `帮我分析一下这份附件：${attachments[0].name}`;
  }
  return `帮我结合这 ${attachments.length} 份附件分析处理`;
}
