import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentProfile } from '@dabai/shared';
import type { SchedulerClock } from '../session/scheduler.ts';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-sched-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');
process.env.DABAI_MEMORY_DIR = join(tmpDir, 'store');

const { sessionStore } = await import('../storage/sessionStore.ts');
const { shouldTriggerAgent } = await import('../session/scheduler.ts');

function makeAgent(overrides: Partial<AgentProfile>): AgentProfile {
  return {
    id: 'agent-test',
    name: '测试助手',
    tagline: '定时测试',
    avatar: 'assistant-amber',
    systemPrompt: 'test',
    allowedTools: [],
    schedule: {
      enabled: true,
      repeat: 'daily',
      time: '09:00',
      prompt: '早安',
      lastTriggeredAt: null,
    },
    sessionId: 's-role-test',
    unreadCount: 0,
    isDefault: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('scheduler 定时触发与休眠宽限策略', () => {
  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('daily 准点触发，当日触发后严格去重', () => {
    const clock: SchedulerClock = {
      nowMs: Date.parse('2026-12-04T09:00:10+08:00'),
      dateStr: '2026-12-04',
      hhmm: '09:00',
      isWeekend: false,
    };
    assert.equal(shouldTriggerAgent(makeAgent({}), clock), true);

    const alreadyTriggered = makeAgent({
      schedule: {
        enabled: true,
        repeat: 'daily',
        time: '09:00',
        prompt: '早安',
        lastTriggeredAt: '2026-12-04T01:00:05.000Z', // 东八区 2026-12-04 09:00:05
      },
    });
    assert.equal(shouldTriggerAgent(alreadyTriggered, clock), false);
  });

  it('电脑休眠错过准点但在 15 分钟宽限内会自动补触发，超出宽限则不再乱触发', () => {
    const withinGrace: SchedulerClock = {
      nowMs: Date.parse('2026-12-04T09:12:00+08:00'),
      dateStr: '2026-12-04',
      hhmm: '09:12',
      isWeekend: false,
    };
    const afterGrace: SchedulerClock = {
      nowMs: Date.parse('2026-12-04T09:16:00+08:00'),
      dateStr: '2026-12-04',
      hhmm: '09:16',
      isWeekend: false,
    };
    const beforeTarget: SchedulerClock = {
      nowMs: Date.parse('2026-12-04T08:59:00+08:00'),
      dateStr: '2026-12-04',
      hhmm: '08:59',
      isWeekend: false,
    };

    const agent = makeAgent({});
    assert.equal(shouldTriggerAgent(agent, beforeTarget), false);
    assert.equal(shouldTriggerAgent(agent, withinGrace), true);
    assert.equal(shouldTriggerAgent(agent, afterGrace), false);
  });

  it('weekdays 模式跳过周末', () => {
    const agent = makeAgent({
      schedule: { enabled: true, repeat: 'weekdays', time: '09:00', prompt: '早安', lastTriggeredAt: null },
    });
    const sunday: SchedulerClock = {
      nowMs: Date.parse('2026-12-06T09:00:00+08:00'),
      dateStr: '2026-12-06',
      hhmm: '09:00',
      isWeekend: true,
    };
    assert.equal(shouldTriggerAgent(agent, sunday), false);
  });

  it('interval 模式按间隔分钟精准触发', () => {
    const nowMs = Date.parse('2026-12-04T10:30:00+08:00');
    const clock: SchedulerClock = { nowMs, dateStr: '2026-12-04', hhmm: '10:30', isWeekend: false };

    const notYet = makeAgent({
      schedule: {
        enabled: true,
        repeat: 'interval',
        time: '09:00',
        intervalMinutes: 30,
        prompt: '巡检',
        lastTriggeredAt: new Date(nowMs - 20 * 60_000).toISOString(),
      },
    });
    const due = makeAgent({
      schedule: {
        enabled: true,
        repeat: 'interval',
        time: '09:00',
        intervalMinutes: 30,
        prompt: '巡检',
        lastTriggeredAt: new Date(nowMs - 31 * 60_000).toISOString(),
      },
    });

    assert.equal(shouldTriggerAgent(notYet, clock), false);
    assert.equal(shouldTriggerAgent(due, clock), true);
  });
});
