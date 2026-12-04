import type { RiskTier } from '@dabai/shared';

export interface McpServerConfig {
  id: string;
  name: string;
  enabled?: boolean;
  transport: 'stdio' | 'http';
  /** stdio 模式必填 */
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** http 模式必填 */
  url?: string;
  headers?: Record<string, string>;
  /** 工具风险默认分级（默认 L2；支持显式列出只读 L0 与需审批 L3 工具名） */
  defaultRiskTier?: RiskTier;
  readOnlyTools?: string[];
  approvalTools?: string[];
}

export interface McpConfigFile {
  servers: McpServerConfig[];
}

export interface McpRemoteTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolCallResult {
  content?: Array<{
    type: string;
    text?: string;
    mimeType?: string;
    uri?: string;
  }>;
  isError?: boolean;
}

export interface McpTransportClient {
  initialize(): Promise<void>;
  listTools(): Promise<McpRemoteTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  close(): Promise<void>;
}
