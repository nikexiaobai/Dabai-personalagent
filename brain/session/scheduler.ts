import type { AgentProfile } from '@dabai/shared';
import { governMemories } from '../memory/store.ts';
import { sessionRuntime } from './runtime.ts';

export interface SchedulerClock {
  nowMs: number;
  dateStr: string;
  hhmm: string;
  isWeekend: boolean;
}

const DEFAULT_GRACE_MINUTES = 15;

export function getShanghaiClock(now = new Date()): SchedulerClock {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    nowMs: now.getTime(),
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hhmm: `${map.hour === '24' ? '00' : map.hour}:${map.minute}`,
    isWeekend: map.weekday === 'Sat' || map.weekday === 'Sun',
  };
}

function getShanghaiDate(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

function parseMinutes(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * 判断定时角色是否应触发：
 * - daily / weekdays 支持默认 15 分钟休眠/重启错失宽限窗口，且通过 lastTriggeredAt 严格按日去重
 * - interval 按距上次触发间隔分钟判定
 */
export function shouldTriggerAgent(
  agent: AgentProfile,
  clock: SchedulerClock,
  graceMinutes = DEFAULT_GRACE_MINUTES,
): boolean {
  const s = agent.schedule;
  if (!s || !s.enabled || !agent.sessionId) return false;

  if (s.repeat === 'interval') {
    const mins = Math.max(1, Number(s.intervalMinutes) || 60);
    const lastMs = s.lastTriggeredAt ? Date.parse(s.lastTriggeredAt) : 0;
    return clock.nowMs - lastMs >= mins * 60_000;
  }

  if (s.repeat === 'weekdays' && clock.isWeekend) return false;

  const targetMin = parseMinutes(s.time);
  const nowMin = parseMinutes(clock.hhmm);
  if (targetMin === null || nowMin === null) return false;

  const diff = nowMin - targetMin;
  if (diff < 0 || diff > graceMinutes) return false;

  if (s.lastTriggeredAt && getShanghaiDate(s.lastTriggeredAt) === clock.dateStr) {
    return false;
  }
  return true;
}

/**
 * 轻量定时调度器：
 * - 每 20 秒检查已启用定时的专项角色（支持休眠宽限补触发）
 * - 每 60 秒巡检空闲沙箱并暂停释放资源
 */
export function startAgentScheduler(): () => void {
  let tickCount = 0;
  let lastGovernedDate = '';

  const tick = () => {
    tickCount += 1;
    const clock = getShanghaiClock();

    // 每日自动执行一次记忆治理与过期幂等键清理
    if (clock.dateStr !== lastGovernedDate) {
      lastGovernedDate = clock.dateStr;
      try {
        sessionRuntime.pruneIdempotencyKeys();
        const res = governMemories(clock.nowMs);
        if (res.expiredRemoved + res.bulletsPruned + res.deduplicatedFiles > 0) {
          console.log('[dabai-scheduler] 每日记忆治理完成:', res);
        }
      } catch {
        // ignore governance errors
      }
    }

    for (const agent of sessionRuntime.listAgents()) {
      if (agent.isDefault) continue;
      if (!shouldTriggerAgent(agent, clock)) continue;

      try {
        console.log(`[dabai-scheduler] 触发定时角色：${agent.name} (${clock.hhmm})`);
        sessionRuntime.triggerAgent(agent.id, 'scheduled');
      } catch (err) {
        console.warn(`[dabai-scheduler] 跳过触发 ${agent.name}:`, err instanceof Error ? err.message : err);
      }
    }

    if (tickCount % 3 === 0) {
      void sessionRuntime.reapIdleSandboxes().catch(() => {});
    }
  };

  const timer = setInterval(tick, 20_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
