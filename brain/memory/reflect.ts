import { callToolModel } from '../session/llm.ts';
import { agentMemoryScope, appendMemoryBullet } from './store.ts';

interface ExtractedItem {
  scene: 'profile' | 'project' | 'intention';
  fact: string;
  expiresInHours?: number;
}

const REFLECT_PROMPT = `你是 Dabai 的后台记忆提炼器（融合 Hy-Memory 与 MemOS 机制）。
从本轮对话中仅提取**真正有长期复用价值**的新信息（用户长期偏好 profile、项目关键决策/踩坑 project、或明确待办/短期目标 intention）。
普通闲聊、一次性提问或已有常识直接返回 {"items":[]}。
严格返回 JSON，格式：{"items":[{"scene":"profile|project|intention","fact":"简洁的一句话","expiresInHours":72}]}`;

/**
 * 后台异步反思写入（支持角色作用域隔离与单条待办过期标记，绝不阻塞主对话）
 */
export async function reflectAfterTurn(
  userText: string,
  assistantText: string,
  agentId = 'dabai',
): Promise<void> {
  if (userText.trim().length < 6) return;

  const raw = await callToolModel(
    REFLECT_PROMPT,
    `用户：${userText.slice(0, 600)}\n助手：${assistantText.slice(0, 600)}`,
  );
  if (!raw) return;

  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return;

  const scope = agentMemoryScope(agentId);
  const isCustomAgent = scope !== 'global';

  try {
    const parsed = JSON.parse(match[0]) as { items?: ExtractedItem[] };
    for (const item of (parsed.items ?? []).slice(0, 2)) {
      if (!item?.fact || item.fact.trim().length < 4) continue;

      if (item.scene === 'profile') {
        // 个人偏好默认全局共享
        appendMemoryBullet({
          uri: 'dabai://profile/preferences',
          scope: 'global',
          scene: 'profile',
          tier: 'L0',
          summary: '个人长期画像与沟通/开发偏好',
          bullet: item.fact,
        });
      } else if (item.scene === 'project') {
        appendMemoryBullet({
          uri: isCustomAgent ? `dabai://agents/${agentId}/notes` : 'dabai://projects/dabai/lessons',
          scope,
          scene: 'project',
          tier: 'L2',
          summary: isCustomAgent ? '专项助手沉淀的私有领域记录' : 'Dabai 开发决策与可复用工程经验',
          bullet: item.fact,
        });
      } else if (item.scene === 'intention') {
        const hours = Math.min(Math.max(Number(item.expiresInHours) || 72, 1), 24 * 30);
        const bulletExpiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
        appendMemoryBullet({
          uri: isCustomAgent ? `dabai://agents/${agentId}/intentions` : 'dabai://intentions/active',
          scope,
          scene: 'intention',
          tier: 'L1',
          summary: isCustomAgent ? '专项助手近期任务与目标（单条自动过期）' : '当前短期目标与待办（单条自动过期）',
          bullet: item.fact,
          bulletExpiresAt,
        });
      }
    }
  } catch {
    // 异步反思容错：解析失败静默跳过，绝不影响主流程
  }
}

/**
 * Alma 风格后台小模型起标题（首轮结束后将粗糙截断标题优化为 6-14 字精准标题）
 */
export async function generateSmartTitle(userText: string): Promise<string | null> {
  const title = await callToolModel(
    '你是会话标题生成器。请把用户的第一句话提炼成 4 到 14 个字的极简中文标题，不要加引号、句号或前缀。',
    userText.slice(0, 300),
  );
  if (!title) return null;
  const cleaned = title.replace(/^["'「『【]+|["'」』】.。!！]+$/g, '').trim();
  return cleaned.length >= 2 && cleaned.length <= 24 ? cleaned : null;
}
