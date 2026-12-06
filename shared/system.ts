/** 系统健康、模型设置、MCP 接入与沙箱 */
import type { RiskTier, SandboxProviderType } from './common';
import type { NotificationChannelInfo } from './notification';
import type { ScreenLeaseState } from './session';
import type { WechatBotStatus } from './wechat';

export interface SystemToolInfo {
  name: string;
  title?: string;
  category?: string;
  riskTier: RiskTier;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface McpServerStatus {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  status: 'connected' | 'disabled' | 'error';
  toolCount: number;
  error?: string | null;
}

export interface McpKeyValueView {
  key: string;
  /** 敏感字段（Authorization / Token / Key / Secret / Cookie）仅返回脱敏掩码 */
  value: string;
  secret: boolean;
}

export interface McpServerConfigView {
  id: string;
  name: string;
  enabled: boolean;
  transport: 'stdio' | 'http';
  url?: string;
  headers: McpKeyValueView[];
  command?: string;
  args: string[];
  env: McpKeyValueView[];
  defaultRiskTier: RiskTier;
  readOnlyTools: string[];
  approvalTools: string[];
  disabledTools: string[];
  timeoutMs?: number;
}

export interface UpsertMcpServerRequest {
  id: string;
  name: string;
  enabled?: boolean;
  transport: 'stdio' | 'http';
  url?: string;
  /** 若某敏感 Header 传空字符串或保留脱敏掩码且编辑已有服务，则沿用本地已保存密钥 */
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  /** 若某敏感 Env 传空字符串或保留脱敏掩码且编辑已有服务，则沿用本地已保存密钥 */
  env?: Record<string, string>;
  defaultRiskTier?: RiskTier;
  readOnlyTools?: string[];
  approvalTools?: string[];
  disabledTools?: string[];
  timeoutMs?: number;
}

export interface ModelSettingsView {
  baseUrl: string;
  model: string;
  toolModel: string;
  hasApiKey: boolean;
  /** 仅返回脱敏掩码（如 sk-••••9a2f），严禁向前端回传明文密钥 */
  apiKeyMasked: string;
  source: 'custom' | 'env';
  updatedAt?: string | null;
}

export interface UpdateModelSettingsRequest {
  baseUrl?: string;
  model?: string;
  toolModel?: string;
  /** 不传或留空表示沿用已有 API Key；传新值则覆盖保存 */
  apiKey?: string;
  /** 设为 true 时清空已保存的自定义 API Key（回退 .env） */
  clearApiKey?: boolean;
}

export interface ModelConnectionTestResult {
  ok: boolean;
  model: string;
  baseUrl: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface SystemHealth {
  ok: boolean;
  service: string;
  runtime: string;
  authRequired?: boolean;
  mode: 'llm' | 'mock';
  model: string;
  toolModel: string;
  sandbox: SandboxProviderType;
  agents: number;
  memories: number;
  tasks?: number;
  tools: SystemToolInfo[];
  channels?: NotificationChannelInfo[];
  mcpServers?: McpServerStatus[];
  screenLease?: ScreenLeaseState;
  wechat?: WechatBotStatus;
}

export interface SandboxExecResult {
  sandboxId: string;
  provider: Exclude<SandboxProviderType, 'off'>;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}
