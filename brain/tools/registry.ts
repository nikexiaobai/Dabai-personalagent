import { memoryTools } from './builtin/memory.ts';
import { sandboxTools } from './builtin/sandbox.ts';
import { taskTools } from './builtin/tasks.ts';
import { timeTools } from './builtin/time.ts';
import { webTools } from './builtin/web.ts';
import { workspaceTools } from './builtin/workspace.ts';
import type { AgentTool } from './types.ts';

export type { AgentTool, ToolContext } from './types.ts';

const builtinTools: AgentTool[] = [
  ...timeTools,
  ...taskTools,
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

/**
 * 按前缀热替换动态工具（如 MCP 外部工具重载），原地更新 tools 与 toolMap 保证运行期立即可见
 */
export function replaceDynamicTools(prefix: string, nextTools: readonly AgentTool[]): void {
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    if (tools[i].name.startsWith(prefix)) {
      toolMap.delete(tools[i].name);
      tools.splice(i, 1);
    }
  }
  for (const tool of nextTools) {
    if (!tool.name.startsWith(prefix)) continue;
    if (toolMap.has(tool.name)) {
      const idx = tools.findIndex((t) => t.name === tool.name);
      if (idx >= 0) tools[idx] = tool;
    } else {
      tools.push(tool);
    }
    toolMap.set(tool.name, tool);
  }
}

export function getTool(name: string): AgentTool | undefined {
  return toolMap.get(name);
}

registerTools(builtinTools);
