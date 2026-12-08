/** 助手角色、头像预设与定时计划 */
import type { ScheduleRepeat } from './common';
import type { NotificationChannelId } from './notification';

export type AgentAvatarPresetId =
  | 'assistant-amber'
  | 'assistant-lavender'
  | 'assistant-sky'
  | 'assistant-mint'
  | 'assistant-rose'
  | 'assistant-peach'
  | 'assistant-teal'
  | 'assistant-stone';

export type AgentAvatarMood =
  | 'cheerful'
  | 'calm'
  | 'glasses'
  | 'sprout'
  | 'gentle'
  | 'wink'
  | 'headset'
  | 'focused';

export interface AgentAvatarPreset {
  id: AgentAvatarPresetId;
  label: string;
  bgFrom: string;
  bgTo: string;
  body: string;
  accent: string;
  cheek: string;
  mood: AgentAvatarMood;
}

export const DEFAULT_AGENT_AVATAR: AgentAvatarPresetId = 'assistant-amber';

export const DABAI_BUILTIN_AVATARS = [
  { id: 'dabai', label: '圣诞大白' },
  { id: 'dabai-classic', label: '经典大白（初版）' },
  { id: 'dabai-stare', label: '盯盯大白' },
] as const;

export type DabaiBuiltinAvatarId = (typeof DABAI_BUILTIN_AVATARS)[number]['id'];

export const AGENT_AVATAR_PRESETS: readonly AgentAvatarPreset[] = [
  {
    id: 'assistant-amber',
    label: '晨光助手',
    bgFrom: '#FEF3C7',
    bgTo: '#FDE68A',
    body: '#FFFDF7',
    accent: '#D97706',
    cheek: '#FCA5A5',
    mood: 'cheerful',
  },
  {
    id: 'assistant-lavender',
    label: '星雾助手',
    bgFrom: '#EDE9FE',
    bgTo: '#DDD6FE',
    body: '#FCFBFF',
    accent: '#7C3AED',
    cheek: '#F9A8D4',
    mood: 'calm',
  },
  {
    id: 'assistant-sky',
    label: '晴空助手',
    bgFrom: '#E0F2FE',
    bgTo: '#BAE6FD',
    body: '#F8FCFF',
    accent: '#0284C7',
    cheek: '#FDA4AF',
    mood: 'glasses',
  },
  {
    id: 'assistant-mint',
    label: '薄荷助手',
    bgFrom: '#DCFCE7',
    bgTo: '#BBF7D0',
    body: '#F8FFF9',
    accent: '#059669',
    cheek: '#FDBA74',
    mood: 'sprout',
  },
  {
    id: 'assistant-rose',
    label: '樱花助手',
    bgFrom: '#FFE4E6',
    bgTo: '#FECDD3',
    body: '#FFF9FA',
    accent: '#E11D48',
    cheek: '#FB7185',
    mood: 'gentle',
  },
  {
    id: 'assistant-peach',
    label: '暖杏助手',
    bgFrom: '#FFEDD5',
    bgTo: '#FED7AA',
    body: '#FFFBF5',
    accent: '#EA580C',
    cheek: '#FCA5A5',
    mood: 'wink',
  },
  {
    id: 'assistant-teal',
    label: '青瓷助手',
    bgFrom: '#CCFBF1',
    bgTo: '#99F6E4',
    body: '#F7FFFD',
    accent: '#0D9488',
    cheek: '#FDBA74',
    mood: 'headset',
  },
  {
    id: 'assistant-stone',
    label: '岩灰助手',
    bgFrom: '#E7E5E4',
    bgTo: '#D6D3D1',
    body: '#292524',
    accent: '#F59E0B',
    cheek: '#78716C',
    mood: 'focused',
  },
] as const;

const LEGACY_AVATAR_MAP: Record<string, AgentAvatarPresetId> = {
  '⏰': 'assistant-amber',
  '📝': 'assistant-lavender',
  '💻': 'assistant-sky',
  '📰': 'assistant-teal',
  '📅': 'assistant-peach',
  '💡': 'assistant-amber',
  '📚': 'assistant-mint',
  '🎯': 'assistant-rose',
  '🤖': 'assistant-amber',
};

const PRESET_ID_SET = new Set<string>(AGENT_AVATAR_PRESETS.map((p) => p.id));
const DABAI_BUILTIN_ID_SET = new Set<string>(DABAI_BUILTIN_AVATARS.map((p) => p.id));

const RASTER_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i;

export function isCustomAvatarImage(avatar?: string | null): boolean {
  if (!avatar) return false;
  const clean = avatar.trim();
  if (!clean) return false;
  if (RASTER_DATA_IMAGE_RE.test(clean)) return true;
  if (clean.startsWith('http://') || clean.startsWith('https://')) return true;
  return clean.startsWith('/') && !clean.startsWith('//') && !clean.startsWith('/\\');
}

export function normalizeAgentAvatar(avatar?: string | null): string {
  const raw = (avatar ?? '').trim();
  if (!raw) return DEFAULT_AGENT_AVATAR;
  if (DABAI_BUILTIN_ID_SET.has(raw) || PRESET_ID_SET.has(raw) || isCustomAvatarImage(raw)) return raw;
  return LEGACY_AVATAR_MAP[raw] ?? DEFAULT_AGENT_AVATAR;
}

export function formatAgentSchedule(schedule?: AgentSchedule | null, disabledLabel = ''): string {
  if (!schedule?.enabled) return disabledLabel;
  if (schedule.repeat === 'interval') return `每 ${schedule.intervalMinutes || 60} 分钟`;
  return `${schedule.repeat === 'weekdays' ? '工作日' : '每天'} ${schedule.time}`;
}

export interface AgentSchedule {
  enabled: boolean;
  repeat: ScheduleRepeat;
  /** 本地时间 HH:mm（daily / weekdays 生效，如 "09:00"） */
  time: string;
  /** 间隔分钟数（interval 生效，如 30） */
  intervalMinutes?: number;
  /** 到点时自动触发给该角色执行的指令 */
  prompt: string;
  lastTriggeredAt?: string | null;
}

export interface AgentProfile {
  id: string;
  name: string;
  tagline: string;
  /** 内置大白头像（dabai / dabai-classic / dabai-stare）；预设助手形象 ID；或自定义图片 URL / data:image */
  avatar: string;
  systemPrompt: string;
  /** 空数组表示默认允许全部工具 */
  allowedTools: string[];
  /** 定时触发或 L3 审批时同步推送的外部通知通道 */
  notifyChannels?: NotificationChannelId[];
  schedule: AgentSchedule | null;
  /** 专项角色绑定的专属持续会话 ID（主力大白为 null，支持多对话） */
  sessionId: string | null;
  unreadCount: number;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertAgentRequest {
  name: string;
  tagline?: string;
  avatar?: string;
  systemPrompt: string;
  allowedTools?: string[];
  notifyChannels?: NotificationChannelId[];
  schedule?: AgentSchedule | null;
}
