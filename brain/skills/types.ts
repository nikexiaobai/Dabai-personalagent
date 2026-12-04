import type { RiskTier } from '@dabai/shared';

export interface ToolContext {
  sessionId: string;
  agentId?: string;
}

export interface ToolImageAttachment {
  mimeType: string;
  base64: string;
  label?: string;
}

export interface RichToolResult {
  text: string;
  images?: ToolImageAttachment[];
}

export type ToolExecuteOutput = string | RichToolResult;

export function normalizeToolOutput(output: ToolExecuteOutput): {
  text: string;
  images: ToolImageAttachment[];
} {
  if (typeof output === 'string') {
    return { text: output, images: [] };
  }
  return {
    text: output.text,
    images: Array.isArray(output.images) ? output.images : [],
  };
}

export interface AgentTool {
  name: string;
  title?: string;
  category?: string;
  riskTier: RiskTier;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolExecuteOutput>;
}
