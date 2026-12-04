import { VALID_MEMORY_SCENES, type MemoryScene } from '@dabai/shared';
import { agentMemoryScope, appendMemoryBullet, readMemory, searchMemory } from '../../memory/store.ts';
import type { AgentTool } from '../types.ts';

export const memorySearchTool: AgentTool = {
  name: 'memory_search',
  title: '搜索记忆',
  category: 'memory',
  riskTier: 'L0',
  description: '检索个人偏好、项目经验与短期意图记忆（中文 Trigram FTS5 + 角色作用域隔离）',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: '检索关键词（支持中文子串检索）' } },
    required: ['query'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const q = typeof args.query === 'string' ? args.query.trim() : '';
    if (!q) return '请提供非空检索关键词';
    const hits = searchMemory(q, { agentId: ctx.agentId ?? 'dabai' });
    if (hits.length === 0) return `未检索到与“${q}”相关的记忆条目。`;
    return hits
      .map(
        (m) =>
          `- [${m.tier}/${m.scene}/${m.scope === 'global' ? '全局' : '私有'}] ${m.uri} (v${m.version}): ${m.summary}`,
      )
      .join('\n');
  },
};

export const memoryReadTool: AgentTool = {
  name: 'memory_read',
  title: '读取记忆',
  category: 'memory',
  riskTier: 'L0',
  description: '按 URI 按需下钻读取某条 L1/L2 记忆的完整 Markdown 内容（仅限全局或当前角色私有记忆）',
  parameters: {
    type: 'object',
    properties: {
      uri: { type: 'string', description: '记忆 URI，如 dabai://projects/dabai/lessons' },
    },
    required: ['uri'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const uri = typeof args.uri === 'string' ? args.uri.trim() : '';
    if (!uri) throw new Error('缺少记忆 uri 参数');
    const { meta, content } = readMemory(uri, { agentId: ctx.agentId ?? 'dabai' });
    return meta ? `[${uri} · v${meta.version} · ${meta.scene} · ${meta.scope}]\n\n${content}` : content;
  },
};

export const memoryWriteTool: AgentTool = {
  name: 'memory_write',
  title: '写入记忆',
  category: 'memory',
  riskTier: 'L1',
  description: '当用户明确要求记住某条偏好、经验或待办时，立即追加写入长期记忆（专项助手自动隔离到私有范围）',
  parameters: {
    type: 'object',
    properties: {
      scene: {
        type: 'string',
        enum: ['profile', 'project', 'intention'],
        description: '记忆分类：profile（个人偏好，全局共享）、project（经验记录）、intention（近期目标/待办）',
      },
      fact: { type: 'string', description: '要记住的一条简明事实或待办内容' },
      expiresInDays: {
        type: 'number',
        description: '可选：仅 intention 生效，多少天后自动过期（默认 7 天，范围 1~90）',
      },
    },
    required: ['scene', 'fact'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const scene = typeof args.scene === 'string' ? (args.scene as MemoryScene) : null;
    const fact = typeof args.fact === 'string' ? args.fact.trim() : '';
    if (!scene || !VALID_MEMORY_SCENES.includes(scene)) {
      throw new Error(`scene 仅支持 ${VALID_MEMORY_SCENES.join(' / ')}`);
    }
    if (fact.length < 2 || fact.length > 500) {
      throw new Error('fact 长度需在 2 ~ 500 字符之间');
    }

    const agentId = ctx.agentId ?? 'dabai';
    const ownScope = agentMemoryScope(agentId);
    const isCustom = ownScope !== 'global';

    if (scene === 'profile') {
      const saved = appendMemoryBullet({
        uri: 'dabai://profile/preferences',
        scope: 'global',
        scene: 'profile',
        tier: 'L0',
        summary: '个人长期画像与沟通/开发偏好',
        bullet: fact,
      });
      return `已写入全局个人偏好记忆（${saved.uri} · v${saved.version}）`;
    }

    if (scene === 'project') {
      const saved = appendMemoryBullet({
        uri: isCustom ? `dabai://agents/${agentId}/notes` : 'dabai://projects/dabai/lessons',
        scope: ownScope,
        scene: 'project',
        tier: 'L2',
        summary: isCustom ? '专项助手沉淀的私有领域记录' : 'Dabai 开发决策与可复用工程经验',
        bullet: fact,
      });
      return `已写入${isCustom ? '当前助手私有' : '全局'}经验记忆（${saved.uri} · v${saved.version}）`;
    }

    const days = Math.min(Math.max(Number(args.expiresInDays) || 7, 1), 90);
    const bulletExpiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
    const saved = appendMemoryBullet({
      uri: isCustom ? `dabai://agents/${agentId}/intentions` : 'dabai://intentions/active',
      scope: ownScope,
      scene: 'intention',
      tier: 'L1',
      summary: isCustom ? '专项助手近期任务与目标（单条自动过期）' : '当前短期目标与待办（单条自动过期）',
      bullet: fact,
      bulletExpiresAt,
    });
    return `已写入${isCustom ? '当前助手私有' : '全局'}近期目标记忆（${saved.uri} · v${saved.version}，有效期至 ${bulletExpiresAt.slice(0, 10)}）`;
  },
};

export const memoryTools: AgentTool[] = [memorySearchTool, memoryReadTool, memoryWriteTool];
