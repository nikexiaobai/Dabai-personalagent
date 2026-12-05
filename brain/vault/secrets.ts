import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
  writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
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
  return trimmed;
}

function sanitizeModelId(raw: string, fieldLabel: string): string {
  const cleaned = raw.trim();
  if (!cleaned) throw new Error(`${fieldLabel}不能为空`);
  if (/[\r\n]/.test(cleaned) || cleaned.length > 160) {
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
  return { apiKey, baseUrl, model, toolModel };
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
    if (/[\r\n]/.test(cleanKey)) throw new Error('API Key 不能包含换行符');
    next.apiKey = cleanKey;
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
  const apiKey = draft?.clearApiKey
    ? process.env.LLM_API_KEY?.trim() || ''
    : draft?.apiKey?.trim() || current.apiKey;
  return { apiKey, baseUrl, model, toolModel };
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

/**
 * 解析配置字符串中的 ${ENV_VAR} 占位符（所有环境变量密钥仅允许经由 brain/vault 解析）
 */
export function resolveVaultTemplate(template: string): string {
  return template.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, key: string) => process.env[key]?.trim() || '');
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
