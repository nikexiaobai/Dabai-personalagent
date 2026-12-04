import type { SandboxProviderType } from '@dabai/shared';

/**
 * brain/vault 密钥边界（红线：全仓库只有这里允许读取明文 API Key，严禁透传进 runner 沙箱内部）
 */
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
  const apiKey = process.env.LLM_API_KEY?.trim() || '';
  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.LLM_MODEL?.trim() || 'deepseek-v4.1-flash';
  const toolModel = process.env.TOOL_LLM_MODEL?.trim() || model;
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
