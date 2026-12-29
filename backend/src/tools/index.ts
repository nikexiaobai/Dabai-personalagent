import type { AppConfig } from '../config/env.js';
import type { ToolExecutionResult, ToolSpec } from '../types/index.js';
import { checkedPath, readText, writeText } from './files.js';
import { runBash } from './shell.js';
import { webFetch } from './web.js';

function parameters(required: string[], optional: string[] = []) {
  const properties = Object.fromEntries([...required, ...optional].map((key) => [key, { type: 'string' }]));
  return { type: 'object', properties, required, additionalProperties: false };
}

export const toolSpecs: ToolSpec[] = [
  {
    name: 'read_file', tier: 'auto', parameters: parameters(['path']),
    description: '读取工作区文本文件、data/MEMORY.md 或 data/skills/ 下的技能文件。',
  },
  {
    name: 'web_fetch', tier: 'auto', parameters: parameters(['url']),
    description: '读取公网 HTTP 或 HTTPS 地址的文本内容，不跟随重定向。',
  },
  {
    name: 'write_file', tier: 'confirm', parameters: parameters(['path', 'content']),
    description: '经用户确认后，创建或覆盖工作区文本文件或 data/MEMORY.md。',
  },
  {
    name: 'run_bash', tier: 'confirm', parameters: parameters(['command'], ['cwd']),
    description: '经用户确认后在本机执行 Bash 命令。初始目录 cwd 默认为工作区根目录，无系统沙箱。',
  },
];

export async function executeTool(
  config: AppConfig,
  name: string,
  args: Record<string, unknown>,
  approved: boolean,
  signal: AbortSignal,
): Promise<ToolExecutionResult> {
  const arg = (key: string) => {
    const value = args[key];
    if (typeof value !== 'string' || (key !== 'content' && !value.trim())) {
      throw new Error(`参数 ${key} 无效`);
    }
    return value;
  };

  let result: ToolExecutionResult;
  try {
    signal.throwIfAborted();
    if ((name === 'write_file' || name === 'run_bash') && approved !== true) {
      throw new Error('用户未批准此操作');
    }
    switch (name) {
      case 'read_file': {
        const file = await checkedPath(config, arg('path'), 'read');
        result = { ok: true, output: await readText(file) };
        break;
      }
      case 'write_file': {
        const content = arg('content');
        const file = await checkedPath(config, arg('path'), 'write');
        await writeText(file, content, signal);
        result = { ok: true, output: '文件已写入' };
        break;
      }
      case 'run_bash': {
        const cwd = await checkedPath(config, args.cwd === undefined ? '.' : arg('cwd'), 'cwd');
        result = await runBash(arg('command'), cwd, signal);
        break;
      }
      case 'web_fetch':
        result = { ok: true, output: await webFetch(arg('url'), signal) };
        break;
      default:
        throw new Error('未知工具');
    }
  } catch (error) {
    const output = error instanceof Error ? error.message : '工具执行失败';
    result = { ok: false, output: signal.aborted ? '操作已取消' : output };
  }
  if (config.llmApiKey) result.output = result.output.replaceAll(config.llmApiKey, '[REDACTED]');
  return result;
}
