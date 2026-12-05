import { useId } from 'react';
import {
  AGENT_AVATAR_PRESETS,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentAvatarPreset,
} from '@dabai/shared';
import './AgentAvatar.scss';

export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface AgentAvatarProps {
  avatar?: string | null;
  name?: string;
  size?: AgentAvatarSize;
  rounded?: boolean;
  className?: string;
}

const PRESET_MAP = new Map<string, AgentAvatarPreset>(AGENT_AVATAR_PRESETS.map((p) => [p.id, p]));

function PresetCharacterSvg({ preset }: { preset: AgentAvatarPreset }) {
  const uid = useId().replace(/:/g, '');
  const gradId = `av-bg-${uid}`;
  const isDarkBody = preset.mood === 'focused';
  const ink = isDarkBody ? '#FDE68A' : '#1C1917';
  const strokeInk = isDarkBody ? '#F59E0B' : '#1C1917';

  return (
    <svg viewBox="0 0 48 48" className="agent-avatar__svg" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={preset.bgFrom} />
          <stop offset="100%" stopColor={preset.bgTo} />
        </linearGradient>
      </defs>

      <rect width="48" height="48" fill={`url(#${gradId})`} />
      <ellipse cx="24" cy="9" rx="18" ry="9" fill="#FFFFFF" opacity="0.28" />
      <ellipse cx="24" cy="40" rx="11.5" ry="2.5" fill={preset.accent} opacity="0.16" />

      {/* 角色专属头饰 / 耳机 */}
      {preset.mood === 'cheerful' && (
        <>
          <line x1="24" y1="13.5" x2="24" y2="9.8" stroke={preset.accent} strokeWidth="2" strokeLinecap="round" />
          <circle cx="24" cy="8.2" r="2.3" fill={preset.accent} />
        </>
      )}

      {preset.mood === 'sprout' && (
        <>
          <path d="M24 13.5 V9.5" stroke={preset.accent} strokeWidth="1.9" strokeLinecap="round" />
          <path d="M24 10 C21.2 6.8 17.8 7.6 18.6 10.6 C19.4 12.2 22.2 11.8 24 10 Z" fill={preset.accent} />
          <path d="M24 10.2 C26.6 7.4 29.8 8.2 29 10.9 C28.2 12.4 25.6 11.8 24 10.2 Z" fill={preset.accent} opacity="0.82" />
        </>
      )}

      {preset.mood === 'calm' && (
        <path
          d="M35.5 7.5 L36.4 9.7 L38.6 10.6 L36.4 11.5 L35.5 13.7 L34.6 11.5 L32.4 10.6 L34.6 9.7 Z"
          fill={preset.accent}
          opacity="0.85"
        />
      )}

      {preset.mood === 'headset' && (
        <>
          <path
            d="M11.5 23 C11.5 13.5 16.5 9.2 24 9.2 C31.5 9.2 36.5 13.5 36.5 23"
            fill="none"
            stroke={preset.accent}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <rect x="8.2" y="20" width="3.6" height="9" rx="1.8" fill={preset.accent} />
          <rect x="36.2" y="20" width="3.6" height="9" rx="1.8" fill={preset.accent} />
        </>
      )}

      {preset.mood === 'gentle' && (
        <>
          <circle cx="15.5" cy="14" r="3.4" fill={preset.body} stroke={preset.accent} strokeOpacity="0.22" strokeWidth="1.1" />
          <circle cx="32.5" cy="14" r="3.4" fill={preset.body} stroke={preset.accent} strokeOpacity="0.22" strokeWidth="1.1" />
        </>
      )}

      {/* 小助手主体 */}
      <rect
        x="11"
        y="13"
        width="26"
        height="23.5"
        rx="11.5"
        fill={preset.body}
        stroke={preset.accent}
        strokeOpacity={isDarkBody ? '0.35' : '0.2'}
        strokeWidth="1.2"
      />

      {/* 腮红 */}
      {!isDarkBody && (
        <>
          <ellipse cx="15.4" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity="0.52" />
          <ellipse cx="32.6" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity="0.52" />
        </>
      )}

      {/* 眼睛 */}
      {preset.mood === 'calm' ? (
        <>
          <path d="M16.2 24.4 Q18.5 21.8 20.8 24.4" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
          <path d="M27.2 24.4 Q29.5 21.8 31.8 24.4" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
        </>
      ) : preset.mood === 'wink' ? (
        <>
          <path d="M16.2 24.2 Q18.5 22 20.8 24.2" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="29.5" cy="23.8" r="2.2" fill={ink} />
          <circle cx="30.2" cy="23.1" r="0.75" fill="#FFFFFF" />
        </>
      ) : (
        <>
          <circle cx="18.5" cy="23.8" r="2.15" fill={ink} />
          <circle cx="19.2" cy="23.1" r="0.72" fill="#FFFFFF" />
          <circle cx="29.5" cy="23.8" r="2.15" fill={ink} />
          <circle cx="30.2" cy="23.1" r="0.72" fill="#FFFFFF" />
        </>
      )}

      {/* 晴空助手圆框眼镜 */}
      {preset.mood === 'glasses' && (
        <g fill="none" stroke={preset.accent} strokeWidth="1.55">
          <circle cx="18.5" cy="23.8" r="4" />
          <circle cx="29.5" cy="23.8" r="4" />
          <line x1="22.5" y1="23.8" x2="25.5" y2="23.8" />
        </g>
      )}

      {/* 嘴巴 */}
      {preset.mood === 'focused' ? (
        <path d="M21.4 28.4 Q24 29.8 26.6 28.4" fill="none" stroke="#FDE68A" strokeWidth="1.75" strokeLinecap="round" />
      ) : (
        <path d="M21 27.6 Q24 30.6 27 27.6" fill="none" stroke={strokeInk} strokeWidth="1.85" strokeLinecap="round" />
      )}
    </svg>
  );
}

export function AgentAvatar({
  avatar,
  name = '助手',
  size = 'md',
  rounded = false,
  className = '',
}: AgentAvatarProps) {
  const normalized = normalizeAgentAvatar(avatar);
  const cls = `agent-avatar agent-avatar--${size}${rounded ? ' agent-avatar--round' : ''}${className ? ` ${className}` : ''}`;

  if (normalized === 'dabai') {
    return (
      <span className={cls} title={name}>
        <img src="/avatar.jpg" alt={name} className="agent-avatar__img" />
      </span>
    );
  }

  if (normalized === 'dabai-classic') {
    return (
      <span className={cls} title={name}>
        <img src="/avatar-classic.jpg" alt={name} className="agent-avatar__img" />
      </span>
    );
  }

  if (normalized === 'dabai-stare') {
    return (
      <span className={cls} title={name}>
        <img src="/avatar-stare.png" alt={name} className="agent-avatar__img" />
      </span>
    );
  }

  if (isCustomAvatarImage(normalized)) {
    return (
      <span className={cls} title={name}>
        <img src={normalized} alt={name} className="agent-avatar__img" />
      </span>
    );
  }

  const preset = PRESET_MAP.get(normalized) ?? AGENT_AVATAR_PRESETS[0];
  return (
    <span className={cls} title={name}>
      <PresetCharacterSvg preset={preset} />
    </span>
  );
}
