import { readdir, readFile } from 'node:fs/promises';
import { isBlockedWorkspaceEntry, safeWorkspacePath } from '../guards/workspace.ts';
import type { AgentTool } from '../types.ts';

const MAX_READ_CHARS = 8000;
const MAX_LIST_ENTRIES = 60;

export const listWorkspaceFilesTool: AgentTool = {
  name: 'list_workspace_files',
  riskTier: 'L0',
  description: '列出当前项目指定相对路径下的文件和目录（只读）',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '相对项目根目录路径，默认 "."' } },
    additionalProperties: false,
  },
  async execute(args) {
    const dir = safeWorkspacePath(typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.');
    const entries = await readdir(dir, { withFileTypes: true });
    return (
      entries
        .filter((e) => !isBlockedWorkspaceEntry(e.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, MAX_LIST_ENTRIES)
        .map((e) => `${e.isDirectory() ? '[dir] ' : '[file] '}${e.name}`)
        .join('\n') || '（空目录）'
    );
  },
};

export const readWorkspaceFileTool: AgentTool = {
  name: 'read_workspace_file',
  riskTier: 'L0',
  description: '读取项目工作区内的文本文件（只读，严禁读取 .env）',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '相对项目根目录的文件路径' } },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args) {
    if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('缺少 path 参数');
    const text = await readFile(safeWorkspacePath(args.path.trim()), 'utf8');
    return text.length > MAX_READ_CHARS
      ? `${text.slice(0, MAX_READ_CHARS)}\n\n...（已截断，共 ${text.length} 字符）`
      : text;
  },
};

export const workspaceTools: AgentTool[] = [listWorkspaceFilesTool, readWorkspaceFileTool];
