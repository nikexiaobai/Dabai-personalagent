import { readMemory, searchMemory } from '../../memory/store.ts';
import type { AgentTool } from '../types.ts';

export const memorySearchTool: AgentTool = {
  name: 'memory_search',
  riskTier: 'L0',
  description: '检索个人偏好、项目经验与短期意图记忆（OpenViking + SQLite FTS5）',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: '检索关键词' } },
    required: ['query'],
    additionalProperties: false,
  },
  async execute(args) {
    const q = typeof args.query === 'string' ? args.query.trim() : '';
    if (!q) return '请提供非空检索关键词';
    const hits = searchMemory(q);
    if (hits.length === 0) return `未检索到与“${q}”相关的记忆条目。`;
    return hits.map((m) => `- [${m.tier}/${m.scene}] ${m.uri} (v${m.version}): ${m.summary}`).join('\n');
  },
};

export const memoryReadTool: AgentTool = {
  name: 'memory_read',
  riskTier: 'L0',
  description: '按 URI 按需下钻读取某条 L1/L2 记忆的完整 Markdown 内容',
  parameters: {
    type: 'object',
    properties: {
      uri: { type: 'string', description: '记忆 URI，如 dabai://projects/dabai/lessons' },
    },
    required: ['uri'],
    additionalProperties: false,
  },
  async execute(args) {
    const uri = typeof args.uri === 'string' ? args.uri.trim() : '';
    if (!uri) throw new Error('缺少记忆 uri 参数');
    const { meta, content } = readMemory(uri);
    return meta ? `[${uri} · v${meta.version} · ${meta.scene}]\n\n${content}` : content;
  },
};

export const memoryTools: AgentTool[] = [memorySearchTool, memoryReadTool];
