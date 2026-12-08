import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

/**
 * 腾讯官方个人微信 Bot（iLink / ClawBot v2.4.10）纯 Node 协议客户端
 * 零重型框架依赖，所有外部 HTTP 请求支持注入 fetcher 以便全量单元测试。
 */
export const ILINK_QR_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const ILINK_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';
export const ILINK_APP_ID = 'bot';
export const ILINK_CHANNEL_VERSION = '2.4.10';
/** uint32 0x0002040A = (2 << 16) | (4 << 8) | 10 */
export const ILINK_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 10);
export const ILINK_BOT_TYPE = '3';
export const STALE_TOKEN_ERRCODE = -14;

const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
const DEFAULT_API_TIMEOUT_MS = 15_000;
const DEFAULT_CONFIG_TIMEOUT_MS = 10_000;
const MAX_WECHAT_CHUNK_CHARS = 1800;

export type WechatFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const WechatMessageType = {
  NONE: 0,
  USER: 1,
  BOT: 2,
} as const;

export const WechatMessageItemType = {
  NONE: 0,
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
} as const;

export const WechatMessageState = {
  NEW: 0,
  GENERATING: 1,
  FINISH: 2,
} as const;

export const WechatTypingStatus = {
  TYPING: 1,
  CANCEL: 2,
} as const;

export interface WechatCdnMedia {
  encrypt_query_param?: string;
  aes_key?: string;
  encrypt_type?: number;
  full_url?: string;
}

export interface WechatImageItem {
  media?: WechatCdnMedia;
  thumb_media?: WechatCdnMedia;
  aeskey?: string;
  url?: string;
}

export interface WechatVoiceItem {
  media?: WechatCdnMedia;
  text?: string;
  playtime?: number;
}

export interface WechatFileItem {
  media?: WechatCdnMedia;
  file_name?: string;
  len?: string;
}

export interface WechatMessageItem {
  type?: number;
  text_item?: { text?: string };
  image_item?: WechatImageItem;
  voice_item?: WechatVoiceItem;
  file_item?: WechatFileItem;
  video_item?: { media?: WechatCdnMedia };
  ref_msg?: {
    title?: string;
    message_item?: WechatMessageItem;
  };
}

export interface WechatWireMessage {
  seq?: number;
  message_id?: string;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  session_id?: string;
  group_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: WechatMessageItem[];
  context_token?: string;
}

export interface WechatQrCodeResp {
  qrcode: string;
  qrcode_img_content: string;
}

export type WechatQrPollStatus =
  | 'wait'
  | 'scaned'
  | 'confirmed'
  | 'expired'
  | 'scaned_but_redirect'
  | 'need_verifycode'
  | 'verify_code_blocked'
  | 'binded_redirect';

export interface WechatQrStatusResp {
  status: WechatQrPollStatus;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
}

export interface WechatGetUpdatesResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WechatWireMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

export interface WechatSendMessageResp {
  message_id?: string;
  ret?: number;
  errmsg?: string;
}

export interface WechatGetConfigResp {
  ret?: number;
  errmsg?: string;
  typing_ticket?: string;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function randomWechatUin(): string {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), 'utf8').toString('base64');
}

function buildBaseInfo() {
  return {
    channel_version: ILINK_CHANNEL_VERSION,
    bot_agent: 'Dabai/0.5',
  };
}

function buildCommonHeaders(): Record<string, string> {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': ILINK_APP_CLIENT_VERSION,
  };
}

function buildPostHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
    ...buildCommonHeaders(),
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

const LOSSLESS_ID_FIELDS = new Set(['message_id', 'msg_id', 'svr_id']);

/**
 * 在 JSON.parse 之前把 uint64 消息 ID 字段自动加引号，防止 JS Number 超过 2^53 丢失精度
 */
export function parseWeixinApiJson<T>(rawText: string): T {
  let output = '';
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }

    const stringStart = index;
    index++;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        break;
      }
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;

    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? '')) cursor++;
    if (rawText[cursor] !== ':') continue;

    let key: unknown;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== 'string' || !LOSSLESS_ID_FIELDS.has(key)) continue;

    output += rawText.slice(index, cursor + 1);
    cursor++;
    while (/\s/.test(rawText[cursor] ?? '')) {
      output += rawText[cursor++];
    }
    const numberStart = cursor;
    if (rawText[cursor] === '-') cursor++;
    while (/\d/.test(rawText[cursor] ?? '')) cursor++;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output) as T;
}

function combineSignals(timeoutMs?: number, external?: AbortSignal): { signal?: AbortSignal; cleanup: () => void } {
  const internal = timeoutMs && timeoutMs > 0 ? new AbortController() : undefined;
  const timer = internal && timeoutMs ? setTimeout(() => internal.abort(), timeoutMs) : undefined;
  timer?.unref?.();

  const onAbort = () => internal?.abort();
  if (external && internal) {
    if (external.aborted) internal.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }

  return {
    signal: internal?.signal ?? external,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (external && internal) external.removeEventListener('abort', onAbort);
    },
  };
}

function formatNetworkError(err: unknown): Error {
  if (err instanceof Error && err.name === 'AbortError') return err;
  const cause = err && typeof err === 'object' && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  const causeMsg =
    cause && typeof cause === 'object'
      ? (cause as { code?: string; message?: string }).code || (cause as { message?: string }).message
      : typeof cause === 'string'
        ? cause
        : '';
  const baseMsg = err instanceof Error ? err.message : String(err);
  return new Error(causeMsg ? `${baseMsg} (${causeMsg})` : baseMsg);
}

async function ilinkGet(
  baseUrl: string,
  endpoint: string,
  opts: { timeoutMs?: number; abortSignal?: AbortSignal; fetcher?: WechatFetcher } = {},
): Promise<string> {
  const fetcher = opts.fetcher ?? fetch;
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl));
  const { signal, cleanup } = combineSignals(opts.timeoutMs, opts.abortSignal);
  try {
    let res: Response;
    try {
      res = await fetcher(url.toString(), {
        method: 'GET',
        headers: buildCommonHeaders(),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw formatNetworkError(err);
    }
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`微信接口错误 (${res.status}): ${raw.slice(0, 180)}`);
    }
    return raw;
  } finally {
    cleanup();
  }
}

async function ilinkPost(
  baseUrl: string,
  endpoint: string,
  bodyObj: Record<string, unknown>,
  opts: { token?: string; timeoutMs?: number; abortSignal?: AbortSignal; fetcher?: WechatFetcher } = {},
): Promise<string> {
  const fetcher = opts.fetcher ?? fetch;
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl));
  const { signal, cleanup } = combineSignals(opts.timeoutMs, opts.abortSignal);
  try {
    let res: Response;
    try {
      res = await fetcher(url.toString(), {
        method: 'POST',
        headers: buildPostHeaders(opts.token),
        body: JSON.stringify(bodyObj),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw formatNetworkError(err);
    }
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`微信接口错误 (${res.status}): ${raw.slice(0, 180)}`);
    }
    return raw;
  } finally {
    cleanup();
  }
}

export async function fetchWechatQrCode(
  localTokens: string[] = [],
  fetcher?: WechatFetcher,
): Promise<WechatQrCodeResp> {
  const raw = await ilinkPost(
    ILINK_QR_BASE_URL,
    `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(ILINK_BOT_TYPE)}`,
    { local_token_list: localTokens.slice(0, 10) },
    { timeoutMs: DEFAULT_API_TIMEOUT_MS, fetcher },
  );
  const parsed = JSON.parse(raw) as Partial<WechatQrCodeResp>;
  if (!parsed.qrcode || !parsed.qrcode_img_content) {
    throw new Error('微信服务端未返回有效登录二维码，请稍后重试');
  }
  return { qrcode: parsed.qrcode, qrcode_img_content: parsed.qrcode_img_content };
}

export async function pollWechatQrStatus(params: {
  baseUrl: string;
  qrcode: string;
  verifyCode?: string;
  abortSignal?: AbortSignal;
  fetcher?: WechatFetcher;
}): Promise<WechatQrStatusResp> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(params.qrcode)}`;
  if (params.verifyCode?.trim()) {
    endpoint += `&verify_code=${encodeURIComponent(params.verifyCode.trim())}`;
  }
  try {
    const raw = await ilinkGet(params.baseUrl, endpoint, {
      timeoutMs: DEFAULT_LONG_POLL_TIMEOUT_MS,
      abortSignal: params.abortSignal,
      fetcher: params.fetcher,
    });
    return JSON.parse(raw) as WechatQrStatusResp;
  } catch (err) {
    if (params.abortSignal?.aborted) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'wait' };
    }
    // 网关短暂超时按 wait 处理，避免单次抖动中断扫码体验
    return { status: 'wait' };
  }
}

export async function getWechatUpdates(params: {
  baseUrl: string;
  token: string;
  getUpdatesBuf?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  fetcher?: WechatFetcher;
}): Promise<WechatGetUpdatesResp> {
  const timeoutMs = params.timeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;
  try {
    const raw = await ilinkPost(
      params.baseUrl,
      'ilink/bot/getupdates',
      {
        get_updates_buf: params.getUpdatesBuf ?? '',
        base_info: buildBaseInfo(),
      },
      {
        token: params.token,
        timeoutMs,
        abortSignal: params.abortSignal,
        fetcher: params.fetcher,
      },
    );
    return parseWeixinApiJson<WechatGetUpdatesResp>(raw);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ret: 0, msgs: [], get_updates_buf: params.getUpdatesBuf ?? '' };
    }
    throw err;
  }
}

/**
 * 将长文本按自然段落切分为微信友好的分片（每片 <= 1800 字符）
 */
export function splitWechatText(text: string, maxChars = MAX_WECHAT_CHUNK_CHARS): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > maxChars) {
    const slice = rest.slice(0, maxChars);
    let cut = slice.lastIndexOf('\n\n');
    if (cut < maxChars * 0.45) cut = slice.lastIndexOf('\n');
    if (cut < maxChars * 0.45) cut = maxChars;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

/**
 * 将 Markdown 回复整理为微信手机端最清爽易读的排版
 */
export function formatMarkdownForWechat(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+(.+)$/gm, '【$1】')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '「$1」')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .replace(/^[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function sendWechatText(params: {
  baseUrl: string;
  token: string;
  toUserId: string;
  text: string;
  contextToken?: string;
  fetcher?: WechatFetcher;
}): Promise<string[]> {
  const chunks = splitWechatText(params.text);
  const messageIds: string[] = [];

  for (const chunk of chunks) {
    const clientId = `dabai-wx-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const raw = await ilinkPost(
      params.baseUrl,
      'ilink/bot/sendmessage',
      {
        msg: {
          from_user_id: '',
          to_user_id: params.toUserId,
          client_id: clientId,
          message_type: WechatMessageType.BOT,
          message_state: WechatMessageState.FINISH,
          item_list: [{ type: WechatMessageItemType.TEXT, text_item: { text: chunk } }],
          ...(params.contextToken ? { context_token: params.contextToken } : {}),
        },
        base_info: buildBaseInfo(),
      },
      { token: params.token, timeoutMs: DEFAULT_API_TIMEOUT_MS, fetcher: params.fetcher },
    );
    const resp = parseWeixinApiJson<WechatSendMessageResp>(raw);
    if (resp.ret && resp.ret !== 0) {
      throw new Error(`微信发送消息失败 (ret=${resp.ret}): ${resp.errmsg || '未知错误'}`);
    }
    messageIds.push(resp.message_id || clientId);
  }
  return messageIds;
}

export async function fetchWechatTypingTicket(params: {
  baseUrl: string;
  token: string;
  userId: string;
  contextToken?: string;
  fetcher?: WechatFetcher;
}): Promise<string | null> {
  try {
    const raw = await ilinkPost(
      params.baseUrl,
      'ilink/bot/getconfig',
      {
        ilink_user_id: params.userId,
        ...(params.contextToken ? { context_token: params.contextToken } : {}),
        base_info: buildBaseInfo(),
      },
      { token: params.token, timeoutMs: DEFAULT_CONFIG_TIMEOUT_MS, fetcher: params.fetcher },
    );
    const resp = JSON.parse(raw) as WechatGetConfigResp;
    return resp.typing_ticket?.trim() || null;
  } catch {
    return null;
  }
}

export async function sendWechatTyping(params: {
  baseUrl: string;
  token: string;
  userId: string;
  typingTicket: string;
  typing: boolean;
  fetcher?: WechatFetcher;
}): Promise<void> {
  try {
    await ilinkPost(
      params.baseUrl,
      'ilink/bot/sendtyping',
      {
        ilink_user_id: params.userId,
        typing_ticket: params.typingTicket,
        status: params.typing ? WechatTypingStatus.TYPING : WechatTypingStatus.CANCEL,
        base_info: buildBaseInfo(),
      },
      { token: params.token, timeoutMs: DEFAULT_CONFIG_TIMEOUT_MS, fetcher: params.fetcher },
    );
  } catch {
    // 输入态提示失败不影响正常对话
  }
}

export async function notifyWechatStart(
  baseUrl: string,
  token: string,
  fetcher?: WechatFetcher,
): Promise<void> {
  try {
    await ilinkPost(
      baseUrl,
      'ilink/bot/msg/notifystart',
      { base_info: buildBaseInfo() },
      { token, timeoutMs: DEFAULT_CONFIG_TIMEOUT_MS, fetcher },
    );
  } catch {
    // 忽略非关键生命周期通知失败
  }
}

export async function notifyWechatStop(
  baseUrl: string,
  token: string,
  fetcher?: WechatFetcher,
): Promise<void> {
  try {
    await ilinkPost(
      baseUrl,
      'ilink/bot/msg/notifystop',
      { base_info: buildBaseInfo() },
      { token, timeoutMs: 4_000, fetcher },
    );
  } catch {
    // 忽略退出阶段非关键通知失败
  }
}

function parseAes128Key(rawHexOrBase64: string, isRawHex = false): Buffer {
  if (isRawHex && /^[0-9a-fA-F]{32}$/.test(rawHexOrBase64.trim())) {
    return Buffer.from(rawHexOrBase64.trim(), 'hex');
  }
  const decoded = Buffer.from(rawHexOrBase64.trim(), 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) {
    return Buffer.from(decoded.toString('ascii'), 'hex');
  }
  throw new Error('无效的微信媒体 AES 密钥');
}

function detectImageMime(buf: Buffer): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 4 && buf.toString('ascii', 0, 3) === 'GIF') {
    return 'image/gif';
  }
  return 'image/jpeg';
}

const MAX_WECHAT_IMAGE_BYTES = 8 * 1024 * 1024;

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  const lenHeader = Number(res.headers.get('content-length'));
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) return null;
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > maxBytes) return null;
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  return Buffer.concat(chunks);
}

/**
 * 下载并解密微信图片附件（支持 AES-128-ECB 加密 CDN 媒体或明文 URL），返回 base64 供多模态模型直接查看
 */
export async function downloadWechatImage(
  imageItem: WechatImageItem,
  fetcher: WechatFetcher = fetch,
): Promise<{ mimeType: string; base64: string } | null> {
  const media = imageItem.media ?? imageItem.thumb_media;
  const directUrl =
    media?.full_url ||
    imageItem.url ||
    (media?.encrypt_query_param
      ? `${ILINK_CDN_BASE_URL}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
      : '');
  if (!directUrl) return null;

  try {
    const parsed = new URL(directUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }

  const res = await fetcher(directUrl, { signal: AbortSignal.timeout(DEFAULT_API_TIMEOUT_MS) });
  if (!res.ok) return null;
  const rawBytes = await readBoundedBytes(res, MAX_WECHAT_IMAGE_BYTES);
  if (!rawBytes) return null;
  let bytes: Buffer = rawBytes;

  const keyRaw = imageItem.aeskey?.trim() || media?.aes_key?.trim() || '';
  if (keyRaw) {
    const key = parseAes128Key(keyRaw, Boolean(imageItem.aeskey?.trim()));
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    bytes = Buffer.concat([decipher.update(bytes), decipher.final()]);
  }

  return {
    mimeType: detectImageMime(bytes),
    base64: bytes.toString('base64'),
  };
}

export interface ParsedWechatInbound {
  messageId: string;
  fromUserId: string;
  contextToken?: string;
  text: string;
  images: WechatImageItem[];
  fileNames: string[];
}

/**
 * 从单条 iLink WeixinMessage 中提取干净的用户意图（支持文本、语音转写文本、引用摘要与图片附件）
 */
export function extractInboundWechatMessage(msg: WechatWireMessage): ParsedWechatInbound | null {
  if (msg.message_type !== WechatMessageType.USER) return null;
  const fromUserId = msg.from_user_id?.trim() || '';
  if (!fromUserId) return null;

  const textParts: string[] = [];
  const images: WechatImageItem[] = [];
  const fileNames: string[] = [];

  for (const item of msg.item_list ?? []) {
    if (item.ref_msg?.title?.trim()) {
      textParts.push(`[引用消息] ${item.ref_msg.title.trim()}`);
    }
    if (item.type === WechatMessageItemType.TEXT && item.text_item?.text?.trim()) {
      textParts.push(item.text_item.text.trim());
    } else if (item.type === WechatMessageItemType.VOICE) {
      if (item.voice_item?.text?.trim()) {
        textParts.push(item.voice_item.text.trim());
      } else {
        textParts.push('（用户发送了一条微信语音，但未附带文字转写）');
      }
    } else if (item.type === WechatMessageItemType.IMAGE && item.image_item) {
      images.push(item.image_item);
    } else if (item.type === WechatMessageItemType.FILE && item.file_item) {
      fileNames.push(item.file_item.file_name || '未命名文件');
    }
  }

  if (fileNames.length > 0) {
    textParts.push(`[微信文件] ${fileNames.join('、')}`);
  }

  const text = textParts.join('\n').trim();
  if (!text && images.length === 0) return null;

  const messageId =
    msg.message_id ||
    msg.client_id ||
    `wx-${msg.seq ?? 0}-${msg.create_time_ms ?? Date.now()}-${fromUserId.slice(-6)}`;

  return {
    messageId,
    fromUserId,
    contextToken: msg.context_token?.trim() || undefined,
    text,
    images,
    fileNames,
  };
}
