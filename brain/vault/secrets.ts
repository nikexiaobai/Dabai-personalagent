import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  ModelSettingsView,
  SandboxProviderType,
  UpdateModelSettingsRequest,
} from '@dabai/shared';

/**
 * brain/vault 密钥边界（红线：全仓库只有这里允许读取与落盘明文 API Key，严禁透传进 runner 沙箱或接口响应）
 */
const DEFAULT_LLM_SETTINGS_PATH = resolve(import.meta.dirname, 'llm.settings.json');

interface PersistedLLMSettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  toolModel?: string;
  updatedAt?: string;
}

function getLLMSettingsPath(): string {
  return process.env.DABAI_LLM_SETTINGS_PATH?.trim() || DEFAULT_LLM_SETTINGS_PATH;
}

function readPersistedLLMSettings(): PersistedLLMSettings | null {
  const filePath = getLLMSettingsPath();
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as PersistedLLMSettings;
  } catch {
    return null;
  }
}

function writePersistedLLMSettings(next: PersistedLLMSettings): void {
  const filePath = getLLMSettingsPath();
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('API 地址格式无效，请填写完整的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('API 地址仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('API 地址格式无效：不能包含查询参数、锚点或内嵌凭据');
  }
  return trimmed;
}

export function isLocalLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function sanitizeModelId(raw: string, fieldLabel: string): string {
  const cleaned = raw.trim();
  if (!cleaned) throw new Error(`${fieldLabel}不能为空`);
  if (/[\r\n\0]/.test(cleaned) || cleaned.length > 160) {
    throw new Error(`${fieldLabel}格式不合法`);
  }
  return cleaned;
}

export function maskApiKey(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export interface LLMConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  toolModel: string;
  /** 是否允许免 API Key 直连（用于自定义指向本机 Ollama / LM Studio / vLLM 等本地推理服务） */
  allowKeylessLocal: boolean;
}

export interface SandboxVaultConfig {
  provider: SandboxProviderType;
  e2bApiKey: string;
  dockerImage: string;
}

export interface NotificationVaultConfig {
  feishuWebhookUrl: string;
  feishuWebhookSecret: string;
  telegramBotToken: string;
  telegramChatId: string;
  ntfyTopicUrl: string;
  ntfyToken: string;
  customWebhookUrl: string;
  customWebhookToken: string;
}

export function getNotificationVaultConfig(): NotificationVaultConfig {
  return {
    feishuWebhookUrl: process.env.FEISHU_WEBHOOK_URL?.trim() || '',
    feishuWebhookSecret: process.env.FEISHU_WEBHOOK_SECRET?.trim() || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID?.trim() || '',
    ntfyTopicUrl: process.env.NTFY_TOPIC_URL?.trim() || '',
    ntfyToken: process.env.NTFY_TOKEN?.trim() || '',
    customWebhookUrl: process.env.CUSTOM_WEBHOOK_URL?.trim() || '',
    customWebhookToken: process.env.CUSTOM_WEBHOOK_TOKEN?.trim() || '',
  };
}

export function getLLMConfig(): LLMConfig {
  const persisted = readPersistedLLMSettings();
  const envApiKey = process.env.LLM_API_KEY?.trim() || '';
  const envBaseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const envModel = process.env.LLM_MODEL?.trim() || 'deepseek-v4.1-flash';
  const envToolModel = process.env.TOOL_LLM_MODEL?.trim() || '';

  const apiKey = persisted?.apiKey?.trim() || envApiKey;
  const baseUrl = (persisted?.baseUrl?.trim() || envBaseUrl).replace(/\/+$/, '');
  const model = persisted?.model?.trim() || envModel;
  const toolModel = persisted?.toolModel?.trim() || (persisted?.model?.trim() ? model : envToolModel || model);
  const hasExplicitLocalUrl = Boolean(persisted?.baseUrl?.trim() || process.env.LLM_BASE_URL?.trim());
  const allowKeylessLocal = !apiKey && hasExplicitLocalUrl && isLocalLoopbackBaseUrl(baseUrl);
  return { apiKey, baseUrl, model, toolModel, allowKeylessLocal };
}

export function getModelSettingsView(): ModelSettingsView {
  const persisted = readPersistedLLMSettings();
  const effective = getLLMConfig();
  return {
    baseUrl: effective.baseUrl,
    model: effective.model,
    toolModel: effective.toolModel,
    hasApiKey: Boolean(effective.apiKey),
    apiKeyMasked: maskApiKey(effective.apiKey),
    source: persisted ? 'custom' : 'env',
    updatedAt: persisted?.updatedAt ?? null,
  };
}

export function saveModelSettings(input: UpdateModelSettingsRequest): ModelSettingsView {
  const prev = readPersistedLLMSettings() ?? {};
  const next: PersistedLLMSettings = { ...prev };

  if (input.baseUrl !== undefined) {
    next.baseUrl = normalizeBaseUrl(input.baseUrl);
  }
  if (input.model !== undefined) {
    next.model = sanitizeModelId(input.model, '主对话模型');
  }
  if (input.toolModel !== undefined) {
    const trimmed = input.toolModel.trim();
    if (!trimmed) {
      delete next.toolModel;
    } else {
      next.toolModel = sanitizeModelId(trimmed, '工具调度模型');
    }
  }
  if (input.clearApiKey) {
    delete next.apiKey;
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    const cleanKey = input.apiKey.trim();
    if (/[\r\n\0]/.test(cleanKey)) throw new Error('API Key 不能包含换行符或控制字符');
    // 防止前端误将脱敏掩码（如 sk-1••••9abc）回传覆盖真实密钥
    if (!cleanKey.includes('••••')) {
      next.apiKey = cleanKey;
    }
  }

  next.updatedAt = new Date().toISOString();
  writePersistedLLMSettings(next);
  return getModelSettingsView();
}

export function resetModelSettings(): ModelSettingsView {
  const filePath = getLLMSettingsPath();
  if (existsSync(filePath)) {
    rmSync(filePath, { force: true });
  }
  return getModelSettingsView();
}

export function resolveTestLLMConfig(draft?: UpdateModelSettingsRequest): LLMConfig {
  const current = getLLMConfig();
  const baseUrl = draft?.baseUrl?.trim() ? normalizeBaseUrl(draft.baseUrl) : current.baseUrl;
  const model = draft?.model?.trim() ? sanitizeModelId(draft.model, '主对话模型') : current.model;
  const toolModel = draft?.toolModel?.trim()
    ? sanitizeModelId(draft.toolModel, '工具调度模型')
    : current.toolModel;
  const draftKey = draft?.apiKey?.trim();
  const validDraftKey = draftKey && !draftKey.includes('••••') ? draftKey : '';
  const apiKey = draft?.clearApiKey
    ? process.env.LLM_API_KEY?.trim() || ''
    : validDraftKey || current.apiKey;
  const allowKeylessLocal = !apiKey && isLocalLoopbackBaseUrl(baseUrl);
  return { apiKey, baseUrl, model, toolModel, allowKeylessLocal };
}

export function getOwnerToken(): string {
  return process.env.OWNER_TOKEN?.trim() || '';
}

export interface WebSearchVaultConfig {
  tavilyApiKey: string;
  braveApiKey: string;
}

export function getWebSearchVaultConfig(): WebSearchVaultConfig {
  return {
    tavilyApiKey: process.env.TAVILY_API_KEY?.trim() || '',
    braveApiKey: process.env.BRAVE_SEARCH_API_KEY?.trim() || '',
  };
}

const SAFE_CHILD_BASE_ENV_KEYS = ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'NODE_ENV'];

/** 严禁通过 MCP ${VAR} 模板外泄的 Brain 核心保险柜环境变量名 */
const PROTECTED_VAULT_ENV_KEYS = new Set([
  'OWNER_TOKEN',
  'LLM_API_KEY',
  'E2B_API_KEY',
  'FEISHU_WEBHOOK_URL',
  'FEISHU_WEBHOOK_SECRET',
  'TELEGRAM_BOT_TOKEN',
  'NTFY_TOKEN',
  'CUSTOM_WEBHOOK_URL',
  'CUSTOM_WEBHOOK_TOKEN',
  'TAVILY_API_KEY',
  'BRAVE_SEARCH_API_KEY',
]);

/**
 * 解析配置字符串中的 ${ENV_VAR} 或 ${ENV:ENV_VAR} 占位符（禁止引用 Brain 自身核心主密钥）
 */
export function resolveVaultTemplate(template: string): string {
  return template.replace(/\$\{(?:ENV:)?([A-Z0-9_]+)\}/g, (_match, key: string) => {
    if (PROTECTED_VAULT_ENV_KEYS.has(key)) return '';
    return process.env[key]?.trim() || '';
  });
}

/**
 * 为外部 MCP 子进程构造最小隔离环境变量：
 * 仅透传基础系统路径变量 + 配置中显式声明的 env，严禁泄漏 LLM_API_KEY / E2B_API_KEY / OWNER_TOKEN
 */
export function buildIsolatedChildEnv(declaredEnv?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SAFE_CHILD_BASE_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) out[key] = val;
  }
  if (declaredEnv) {
    for (const [k, v] of Object.entries(declaredEnv)) {
      if (typeof v === 'string') {
        out[k] = resolveVaultTemplate(v);
      }
    }
  }
  return out;
}

export function getSandboxVaultConfig(): SandboxVaultConfig {
  const raw = (process.env.SANDBOX_PROVIDER || '').trim().toLowerCase();
  const e2bApiKey = process.env.E2B_API_KEY?.trim() || '';
  const dockerImage = process.env.DOCKER_SANDBOX_IMAGE?.trim() || 'python:3.12-alpine';

  let provider: SandboxProviderType;
  if (raw === 'e2b' || raw === 'docker' || raw === 'off') {
    provider = raw;
  } else {
    // 默认策略：配置了 E2B_API_KEY 优先走云沙箱，否则走本机 Docker 免费兜底轨
    provider = e2bApiKey ? 'e2b' : 'docker';
  }

  return { provider, e2bApiKey, dockerImage };
}
