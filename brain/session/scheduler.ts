import type { AgentProfile } from '@dabai/shared';
import { sessionRuntime } from './runtime.ts';

function getShanghaiNow() {
  const now = new Date();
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

function shouldTrigger(agent: AgentProfile, clock: ReturnType<typeof getShanghaiNow>): boolean {
  const s = agent.schedule;
  if (!s || !s.enabled || !agent.sessionId) return false;

  if (s.repeat === 'interval') {
    const mins = Math.max(1, Number(s.intervalMinutes) || 60);
    const lastMs = s.lastTriggeredAt ? Date.parse(s.lastTriggeredAt) : 0;
    return clock.nowMs - lastMs >= mins * 60_000;
  }

  if (s.repeat === 'weekdays' && clock.isWeekend) return false;
  if (clock.hhmm !== s.time) return false;

  if (s.lastTriggeredAt && getShanghaiDate(s.lastTriggeredAt) === clock.dateStr) {
    return false;
  }
  return true;
}

/**
 * 轻量定时调度器：每 20 秒检查一次已启用定时的专项角色，到点自动唤醒并主动发消息
 */
export function startAgentScheduler(): () => void {
  const tick = () => {
    const clock = getShanghaiNow();
    for (const agent of sessionRuntime.listAgents()) {
      if (agent.isDefault) continue;
      if (!shouldTrigger(agent, clock)) continue;

      try {
        console.log(`[dabai-scheduler] 触发定时角色：${agent.name} (${clock.hhmm})`);
        sessionRuntime.triggerAgent(agent.id, 'scheduled');
      } catch (err) {
        console.warn(`[dabai-scheduler] 跳过触发 ${agent.name}:`, err instanceof Error ? err.message : err);
      }
    }
  };

  const timer = setInterval(tick, 20_000);
  return () => clearInterval(timer);
}
