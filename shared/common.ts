/** 跨域通用基础枚举（风险分级、投递模式等） */

export type PromptMode = 'steer' | 'follow_up';
export type DeliveryMode = 'prompt' | PromptMode | 'scheduled';
export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3';
export type SandboxProviderType = 'e2b' | 'docker' | 'off';
export type ScheduleRepeat = 'daily' | 'weekdays' | 'interval';

export const VALID_PROMPT_MODES: readonly PromptMode[] = ['steer', 'follow_up'];
export const VALID_SCHEDULE_REPEATS: readonly ScheduleRepeat[] = ['daily', 'weekdays', 'interval'];
export const VALID_RISK_TIERS: readonly RiskTier[] = ['L0', 'L1', 'L2', 'L3'];
export const VALID_SANDBOX_PROVIDERS: readonly SandboxProviderType[] = ['e2b', 'docker', 'off'];
