import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * brain/vault 微信 Bot 凭证与同步游标存储（红线：明文 botToken 仅允许落盘于此，
 * 权限 0600，被 .gitignore 中的 brain/vault/*.json 严格忽略，严禁输出至日志或前端接口）
 */
const DEFAULT_WECHAT_STATE_PATH = resolve(import.meta.dirname, 'wechat.session.json');

export interface PersistedWechatState {
  botToken: string;
  botId: string;
  baseUrl: string;
  ownerUserId?: string;
  syncBuf?: string;
  /** 按微信 userId 持久化最近一次收到的 context_token（回发/主动推送必填） */
  contextTokens?: Record<string, string>;
  /** 微信对话绑定的大白会话 ID（同步展示在网页端侧边栏） */
  sessionId?: string;
  inboundCount?: number;
  outboundCount?: number;
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  connectedAt?: string | null;
}

export function getWechatStatePath(): string {
  return process.env.DABAI_WECHAT_STATE_PATH?.trim() || DEFAULT_WECHAT_STATE_PATH;
}

export function loadWechatState(): PersistedWechatState | null {
  const filePath = getWechatStatePath();
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedWechatState>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.botToken?.trim() || !parsed.botId?.trim() || !parsed.baseUrl?.trim()) {
      return null;
    }
    return {
      botToken: parsed.botToken.trim(),
      botId: parsed.botId.trim(),
      baseUrl: parsed.baseUrl.trim().replace(/\/+$/, ''),
      ownerUserId: parsed.ownerUserId?.trim() || undefined,
      syncBuf: typeof parsed.syncBuf === 'string' ? parsed.syncBuf : '',
      contextTokens:
        parsed.contextTokens && typeof parsed.contextTokens === 'object' ? { ...parsed.contextTokens } : {},
      sessionId: parsed.sessionId?.trim() || undefined,
      inboundCount: typeof parsed.inboundCount === 'number' ? parsed.inboundCount : 0,
      outboundCount: typeof parsed.outboundCount === 'number' ? parsed.outboundCount : 0,
      lastInboundAt: parsed.lastInboundAt ?? null,
      lastOutboundAt: parsed.lastOutboundAt ?? null,
      connectedAt: parsed.connectedAt ?? null,
    };
  } catch {
    return null;
  }
}

export function saveWechatState(state: PersistedWechatState): void {
  const filePath = getWechatStatePath();
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function clearWechatState(): void {
  const filePath = getWechatStatePath();
  if (existsSync(filePath)) {
    rmSync(filePath, { force: true });
  }
}

export function maskWechatId(raw?: string | null): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (clean.length <= 6) return '••••';
  return `${clean.slice(0, 3)}••••${clean.slice(-3)}`;
}
