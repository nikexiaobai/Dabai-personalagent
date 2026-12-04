import type { RiskTier } from '@dabai/shared';

export interface ToolContext {
  sessionId: string;
  agentId?: string;
}

export interface AgentTool {
  name: string;
  riskTier: RiskTier;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}
