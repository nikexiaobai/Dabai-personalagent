import { randomUUID } from 'node:crypto';
import {
  DEFAULT_AGENT_AVATAR,
  normalizeAgentAvatar,
  type AgentProfile,
  type AgentSchedule,
  type NotificationChannelId,
  type UpsertAgentRequest,
} from '@dabai/shared';
import { db, nowIso } from '../db.ts';
import { sessionRepo } from './sessionRepo.ts';

const DEFAULT_DABAI_PROMPT = [
  '你是 Dabai（大白），简洁、可靠、务实的个人 AI 助手。',
  '需要查看时间、项目文件、记忆详情或运行代码计算时优先调用可用工具，不要瞎猜。',
  '在沙箱中运行脚本或代码验证请调用 `sandbox_exec`（零密钥隔离环境）。',
].join('\n');

interface AgentRow {
  id: string;
  name: string;
  tagline: string;
  avatar: string;
  system_prompt: string;
  allowed_tools_json: string;
  notify_channels_json?: string | null;
  schedule_json: string | null;
  session_id: string | null;
  unread_count: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToAgent(r: AgentRow): AgentProfile {
  return {
    id: r.id,
    name: r.name,
    tagline: r.tagline,
    avatar: r.avatar,
    systemPrompt: r.system_prompt,
    allowedTools: safeJsonParse<string[]>(r.allowed_tools_json, []),
    notifyChannels: safeJsonParse<NotificationChannelId[]>(r.notify_channels_json, []),
    schedule: safeJsonParse<AgentSchedule | null>(r.schedule_json, null),
    sessionId: r.session_id,
    unreadCount: r.unread_count,
    isDefault: r.is_default === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const agentRepo = {
  /**
   * 初始化内置主力大白 + 1 个开箱可试的「早间闹钟助手」示例角色（仅首次空表时写入）
   * 同时将历史遗留的工具型 emoji 头像（如 ⏰）平滑迁移为助手形象头像
   */
  ensureDefaultAgents(): void {
    const { cnt } = db.prepare(`SELECT COUNT(*) AS cnt FROM agents`).get() as { cnt: number };
    if (cnt > 0) {
      const rows = db.prepare(`SELECT id, avatar FROM agents WHERE is_default = 0`).all() as Array<{
        id: string;
        avatar: string;
      }>;
      const updateStmt = db.prepare(`UPDATE agents SET avatar = ?, updated_at = ? WHERE id = ?`);
      for (const row of rows) {
        const normalized = normalizeAgentAvatar(row.avatar);
        if (normalized !== row.avatar) {
          updateStmt.run(normalized, nowIso(), row.id);
        }
      }
      return;
    }

    const ts = nowIso();
    db.prepare(
      `INSERT INTO agents (id, name, tagline, avatar, system_prompt, allowed_tools_json, schedule_json, session_id, unread_count, is_default, created_at, updated_at)
       VALUES ('dabai', '大白', '主力个人助手', 'dabai', ?, '[]', NULL, NULL, 0, 1, ?, ?)`,
    ).run(DEFAULT_DABAI_PROMPT, ts, ts);

    // 预置一个示例专项角色，用户可随时编辑、关闭定时或删除
    agentRepo.createAgent({
      name: '早间闹钟助手',
      tagline: '每天早上 9 点叫醒并推送今日清单',
      avatar: DEFAULT_AGENT_AVATAR,
      systemPrompt: [
        '你是用户的专属「早间闹钟助手」，职责只有一件事：用简短、清爽、有行动力的话叫醒用户，并提醒今天最值得先做的 2-3 件事。',
        '每次触发时，先调用 get_current_time 获取当前日期星期，再调用 memory_search / memory_read 翻一下用户近期的短期意图与待办，整理成不超过 120 字的早间行动清单。',
      ].join('\n'),
      allowedTools: ['get_current_time', 'memory_search', 'memory_read'],
      schedule: {
        enabled: true,
        repeat: 'daily',
        time: '09:00',
        prompt: '早安！请查看当前日期和我的近期待办记忆，给我发一条简洁有力的早间起床提醒和今天最优先的行动建议。',
        lastTriggeredAt: null,
      },
    });
  },

  listAgents(): AgentProfile[] {
    const rows = db
      .prepare(`SELECT * FROM agents ORDER BY is_default DESC, created_at ASC`)
      .all() as unknown as AgentRow[];
    return rows.map(rowToAgent);
  },

  getAgent(id: string): AgentProfile | null {
    const row = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as unknown as AgentRow | undefined;
    return row ? rowToAgent(row) : null;
  },

  createAgent(req: UpsertAgentRequest): AgentProfile {
    const id = `agent-${randomUUID().slice(0, 8)}`;
    const sessionId = `s-role-${randomUUID().slice(0, 8)}`;
    const ts = nowIso();
    const name = req.name.trim();
    const tagline = (req.tagline ?? '').trim();
    const rawAvatar = req.avatar && req.avatar.length <= 120_000 ? req.avatar : DEFAULT_AGENT_AVATAR;
    const avatar = normalizeAgentAvatar(rawAvatar);
    const allowedTools = Array.isArray(req.allowedTools) ? req.allowedTools : [];
    const notifyChannels = Array.isArray(req.notifyChannels) ? [...new Set(req.notifyChannels)] : [];
    const schedule = req.schedule ?? null;

    db.exec('BEGIN IMMEDIATE');
    try {
      // 专项角色固定绑定 1 条持续对话流（像微信联系人一样按时间往下排）
      db.prepare(
        `INSERT INTO sessions (id, agent_id, title, status, fencing_token, created_at, updated_at)
         VALUES (?, ?, ?, 'idle', 0, ?, ?)`,
      ).run(sessionId, id, name, ts, ts);

      db.prepare(
        `INSERT INTO agents (id, name, tagline, avatar, system_prompt, allowed_tools_json, notify_channels_json, schedule_json, session_id, unread_count, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      ).run(
        id,
        name,
        tagline,
        avatar,
        req.systemPrompt.trim(),
        JSON.stringify(allowedTools),
        JSON.stringify(notifyChannels),
        schedule ? JSON.stringify(schedule) : null,
        sessionId,
        ts,
        ts,
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    return agentRepo.getAgent(id)!;
  },

  updateAgent(id: string, req: Partial<UpsertAgentRequest>): AgentProfile | null {
    const existing = agentRepo.getAgent(id);
    if (!existing) return null;

    const ts = nowIso();
    const nextName = req.name !== undefined ? req.name.trim() || existing.name : existing.name;
    const nextTagline = req.tagline !== undefined ? req.tagline.trim() : existing.tagline;
    const nextAvatar =
      req.avatar !== undefined && req.avatar.length <= 120_000
        ? normalizeAgentAvatar(req.avatar)
        : existing.avatar;
    const nextPrompt =
      req.systemPrompt !== undefined ? req.systemPrompt.trim() || existing.systemPrompt : existing.systemPrompt;
    const nextTools = req.allowedTools !== undefined ? req.allowedTools : existing.allowedTools;
    const nextChannels =
      req.notifyChannels !== undefined ? [...new Set(req.notifyChannels)] : (existing.notifyChannels ?? []);
    const nextSchedule =
      req.schedule !== undefined
        ? req.schedule
          ? { ...req.schedule, lastTriggeredAt: existing.schedule?.lastTriggeredAt ?? null }
          : null
        : existing.schedule;

    db.prepare(
      `UPDATE agents
       SET name = ?, tagline = ?, avatar = ?, system_prompt = ?, allowed_tools_json = ?, notify_channels_json = ?, schedule_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextName,
      nextTagline,
      nextAvatar,
      nextPrompt,
      JSON.stringify(nextTools),
      JSON.stringify(nextChannels),
      nextSchedule ? JSON.stringify(nextSchedule) : null,
      ts,
      id,
    );

    if (existing.sessionId && nextName !== existing.name) {
      sessionRepo.setTitle(existing.sessionId, nextName);
    }

    return agentRepo.getAgent(id);
  },

  deleteAgent(id: string): { deleted: boolean; sessionId: string | null } {
    const existing = agentRepo.getAgent(id);
    if (!existing || existing.isDefault) return { deleted: false, sessionId: null };
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM agents WHERE id = ?`).run(id);
      if (existing.sessionId) {
        db.prepare(`DELETE FROM sessions WHERE id = ?`).run(existing.sessionId);
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    return { deleted: true, sessionId: existing.sessionId };
  },

  incrementAgentUnread(id: string): void {
    db.prepare(`UPDATE agents SET unread_count = unread_count + 1, updated_at = ? WHERE id = ?`).run(nowIso(), id);
  },

  clearAgentUnread(id: string): void {
    db.prepare(`UPDATE agents SET unread_count = 0 WHERE id = ?`).run(id);
  },

  markAgentTriggered(id: string, triggeredIso: string): void {
    const agent = agentRepo.getAgent(id);
    if (!agent?.schedule) return;
    const updated: AgentSchedule = { ...agent.schedule, lastTriggeredAt: triggeredIso };
    db.prepare(`UPDATE agents SET schedule_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(updated),
      triggeredIso,
      id,
    );
  },
};
