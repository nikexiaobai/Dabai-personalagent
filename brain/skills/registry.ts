import { memoryTools } from './tools/memory.ts';
import { sandboxTools } from './tools/sandbox.ts';
import { timeTools } from './tools/time.ts';
import { webTools } from './tools/web.ts';
import { workspaceTools } from './tools/workspace.ts';
import type { AgentTool } from './types.ts';

export type { AgentTool, ToolContext } from './types.ts';

const builtinTools: AgentTool[] = [
  ...timeTools,
  ...workspaceTools,
  ...memoryTools,
  ...sandboxTools,
  ...webTools,
];

export const tools: AgentTool[] = [];
export const toolMap = new Map<string, AgentTool>();

export function registerTools(list: readonly AgentTool[]): void {
  for (const tool of list) {
    if (toolMap.has(tool.name)) {
      throw new Error(`工具名称重复注册：${tool.name}`);
    }
    tools.push(tool);
    toolMap.set(tool.name, tool);
  }
}

export function getTool(name: string): AgentTool | undefined {
  return toolMap.get(name);
}

registerTools(builtinTools);
