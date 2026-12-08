import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { isBlockedWorkspaceEntry, safeWorkspacePath, WORKSPACE_ROOT } from '../guards/workspace.ts';
import type { AgentTool } from '../types.ts';

const MAX_READ_CHARS = 8000;
const MAX_WRITE_CHARS = 100_000;
const MAX_LIST_ENTRIES = 60;

export const listWorkspaceFilesTool: AgentTool = {
  name: 'list_workspace_files',
  title: '查看目录',
  category: 'workspace',
  riskTier: 'L0',
  description: '列出当前项目指定相对路径下的文件和目录（只读）',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '相对项目根目录路径，默认 "."' } },
    additionalProperties: false,
  },
  async execute(args) {
    const dir = safeWorkspacePath(typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.');
    const relDir = relative(WORKSPACE_ROOT, dir);
    const entries = await readdir(dir, { withFileTypes: true });
    return (
      entries
        .filter((e) => !isBlockedWorkspaceEntry(e.name, relDir))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, MAX_LIST_ENTRIES)
        .map((e) => `${e.isDirectory() ? '[dir] ' : '[file] '}${e.name}`)
        .join('\n') || '（空目录）'
    );
  },
};

export const readWorkspaceFileTool: AgentTool = {
  name: 'read_workspace_file',
  title: '读取文件',
  category: 'workspace',
  riskTier: 'L0',
  description: '读取项目工作区内的文本文件（只读，严禁读取 .env、密钥保险柜与数据库文件）',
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

export const writeWorkspaceFileTool: AgentTool = {
  name: 'write_workspace_file',
  title: '写入文件（需审批）',
  category: 'workspace',
  riskTier: 'L3',
  description: '向项目工作区写入或追加文本文件（L3 高危操作，每次执行均须用户参数摘要审批通过后才落盘）',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '相对项目根目录的目标文件路径（禁止 .env / .db / .git / brain/vault / 越界路径）' },
      content: { type: 'string', description: '要写入的完整文本内容' },
      mode: {
        type: 'string',
        enum: ['overwrite', 'append'],
        description: '写入模式：overwrite（默认覆盖）或 append（末尾追加）',
      },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  async execute(args) {
    const relPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : null;
    const mode = args.mode === 'append' ? 'append' : 'overwrite';
    if (!relPath) throw new Error('缺少 path 参数');
    if (content === null) throw new Error('缺少 content 参数');
    if (content.length > MAX_WRITE_CHARS) {
      throw new Error(`单次写入不能超过 ${MAX_WRITE_CHARS} 字符`);
    }

    const target = safeWorkspacePath(relPath);
    await mkdir(dirname(target), { recursive: true });

    let finalContent = content;
    if (mode === 'append') {
      const prev = await readFile(target, 'utf8').catch(() => '');
      finalContent = prev + content;
    }

    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, finalContent, 'utf8');
      await rename(tmp, target);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }

    return `已${mode === 'append' ? '追加写入' : '写入'}工作区文件 ${relPath}（本次 ${content.length} 字符，当前总计 ${finalContent.length} 字符）`;
  },
};

export const workspaceTools: AgentTool[] = [listWorkspaceFilesTool, readWorkspaceFileTool, writeWorkspaceFileTool];
