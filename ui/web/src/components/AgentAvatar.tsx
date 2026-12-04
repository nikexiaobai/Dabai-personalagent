import { useEffect, useId, useState, type CSSProperties, type MouseEvent } from 'react';
import {
  AGENT_AVATAR_PRESETS,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentAvatarPreset,
} from '@dabai/shared';
import './AgentAvatar.scss';

export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type AgentAvatarState = 'idle' | 'listening' | 'thinking' | 'working' | 'speaking' | 'celebrate';

interface AgentAvatarProps {
  avatar?: string | null;
  name?: string;
  size?: AgentAvatarSize;
  state?: AgentAvatarState;
  animated?: boolean;
  interactive?: boolean;
  rounded?: boolean;
  className?: string;
}

const PRESET_MAP = new Map<string, AgentAvatarPreset>(AGENT_AVATAR_PRESETS.map((p) => [p.id, p]));

function getPhaseDelay(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 1000;
  }
  return `-${((hash % 36) * 0.1).toFixed(1)}s`;
}

function PresetCharacterSvg({
  preset,
  state,
}: {
  preset: AgentAvatarPreset;
  state: AgentAvatarState;
}) {
  const uid = useId().replace(/:/g, '');
  const bgId = `av-bg-${uid}`;
  const bodyId = `av-body-${uid}`;
  const isDarkBody = preset.mood === 'focused';
  const ink = isDarkBody ? '#FDE68A' : '#1C1917';
  const strokeInk = isDarkBody ? '#F59E0B' : '#1C1917';
  const isHappyEyes = state === 'celebrate' || (preset.mood === 'calm' && state === 'idle');
  const isThinkingOrWorking = state === 'thinking' || state === 'working';

  return (
    <svg viewBox="0 0 48 48" className="agent-avatar__svg" aria-hidden="true">
      <defs>
        <radialGradient id={bgId} cx="32%" cy="24%" r="82%">
          <stop offset="0%" stopColor={preset.bgFrom} />
          <stop offset="100%" stopColor={preset.bgTo} />
        </radialGradient>
        <radialGradient id={bodyId} cx="35%" cy="26%" r="76%">
          <stop offset="0%" stopColor={isDarkBody ? '#44403C' : '#FFFFFF'} />
          <stop offset="68%" stopColor={preset.body} />
          <stop offset="100%" stopColor={isDarkBody ? '#1C1917' : preset.bgFrom} />
        </radialGradient>
      </defs>

      {/* 柔和氛围底色 */}
      <rect width="48" height="48" fill={`url(#${bgId})`} />
      <ellipse cx="24" cy="9" rx="19" ry="10" fill="#FFFFFF" opacity="0.34" />

      {/* 说话/思考时的内部微光圈 */}
      {(state === 'speaking' || isThinkingOrWorking) && (
        <circle
          cx="24"
          cy="24.5"
          r="17.5"
          fill="none"
          stroke={preset.accent}
          strokeWidth="1.2"
          className="av-inner-halo"
        />
      )}

      {/* 地面投影（随呼吸与跳跃同步缩放） */}
      <ellipse cx="24" cy="40.2" rx="11.5" ry="2.6" fill={preset.accent} opacity="0.18" className="av-shadow" />

      {/* 角色整体（呼吸、倾斜、跳跃、挤压弹性） */}
      <g className="av-body-group">
        {/* 专属头饰 / 耳机 / 小耳朵（带轻微延迟跟随动效） */}
        <g className="av-accessory">
          {preset.mood === 'cheerful' && (
            <>
              <line x1="24" y1="13.5" x2="24" y2="9.4" stroke={preset.accent} strokeWidth="2" strokeLinecap="round" />
              <circle cx="24" cy="7.8" r="2.4" fill={preset.accent} className="av-orb" />
              <circle cx="23.2" cy="7.1" r="0.7" fill="#FFFFFF" opacity="0.85" />
            </>
          )}

          {preset.mood === 'sprout' && (
            <>
              <path d="M24 13.6 V9.4" stroke={preset.accent} strokeWidth="1.9" strokeLinecap="round" />
              <path d="M24 9.8 C21 6.4 17.5 7.4 18.4 10.5 C19.3 12.2 22.1 11.7 24 9.8 Z" fill={preset.accent} />
              <path
                d="M24 10.1 C26.8 7.2 30.1 8 29.2 10.8 C28.3 12.4 25.6 11.8 24 10.1 Z"
                fill={preset.accent}
                opacity="0.82"
              />
            </>
          )}

          {preset.mood === 'calm' && (
            <path
              d="M35.5 7.2 L36.4 9.5 L38.7 10.4 L36.4 11.3 L35.5 13.6 L34.6 11.3 L32.3 10.4 L34.6 9.5 Z"
              fill={preset.accent}
              className="av-star"
            />
          )}

          {preset.mood === 'headset' && (
            <>
              <path
                d="M11.2 23.2 C11.2 13.4 16.4 9 24 9 C31.6 9 36.8 13.4 36.8 23.2"
                fill="none"
                stroke={preset.accent}
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <rect x="7.8" y="19.8" width="3.8" height="9.2" rx="1.9" fill={preset.accent} />
              <rect x="36.4" y="19.8" width="3.8" height="9.2" rx="1.9" fill={preset.accent} />
              <circle cx="38.3" cy="24.4" r="0.9" fill="#FFFFFF" opacity="0.85" />
            </>
          )}

          {preset.mood === 'gentle' && (
            <>
              <circle
                cx="15.2"
                cy="14.2"
                r="3.7"
                fill={preset.body}
                stroke={preset.accent}
                strokeOpacity="0.22"
                strokeWidth="1.1"
              />
              <circle cx="15.2" cy="14.2" r="1.8" fill={preset.cheek} opacity="0.35" />
              <circle
                cx="32.8"
                cy="14.2"
                r="3.7"
                fill={preset.body}
                stroke={preset.accent}
                strokeOpacity="0.22"
                strokeWidth="1.1"
              />
              <circle cx="32.8" cy="14.2" r="1.8" fill={preset.cheek} opacity="0.35" />
            </>
          )}
        </g>

        {/* 软萌毛绒立体身体 */}
        <rect
          x="10.8"
          y="12.8"
          width="26.4"
          height="24"
          rx="12"
          fill={`url(#${bodyId})`}
          stroke={preset.accent}
          strokeOpacity={isDarkBody ? '0.42' : '0.22'}
          strokeWidth="1.2"
        />

        {/* 额头柔光高光，增强毛绒/Q弹质感 */}
        <ellipse
          cx="19.5"
          cy="16.4"
          rx="5.2"
          ry="2.1"
          fill="#FFFFFF"
          opacity={isDarkBody ? '0.16' : '0.72'}
          transform="rotate(-12 19.5 16.4)"
        />

        {/* 面部表情层（随状态产生视线转移与微点头） */}
        <g className="av-face">
          {/* 腮红 */}
          {!isDarkBody && (
            <g className="av-cheeks">
              <ellipse cx="15.2" cy="27.5" rx="2.5" ry="1.45" fill={preset.cheek} opacity="0.58" />
              <ellipse cx="32.8" cy="27.5" rx="2.5" ry="1.45" fill={preset.cheek} opacity="0.58" />
            </g>
          )}

          {/* 眼睛（自然眨眼、思考转睛、庆祝笑眼） */}
          <g className="av-eyes">
            {isHappyEyes ? (
              <>
                <path
                  d="M16 24.4 Q18.5 21.5 21 24.4"
                  fill="none"
                  stroke={strokeInk}
                  strokeWidth="2.15"
                  strokeLinecap="round"
                />
                <path
                  d="M27 24.4 Q29.5 21.5 32 24.4"
                  fill="none"
                  stroke={strokeInk}
                  strokeWidth="2.15"
                  strokeLinecap="round"
                />
              </>
            ) : preset.mood === 'wink' && state === 'idle' ? (
              <>
                <path
                  d="M16.1 24.2 Q18.5 21.9 20.9 24.2"
                  fill="none"
                  stroke={strokeInk}
                  strokeWidth="2.1"
                  strokeLinecap="round"
                />
                <g className="av-eye-blink">
                  <circle cx="29.5" cy="23.8" r="2.25" fill={ink} />
                  <circle cx="30.25" cy="23.05" r="0.78" fill="#FFFFFF" />
                </g>
              </>
            ) : (
              <g className="av-eye-blink">
                <g className="av-pupils">
                  <circle cx="18.5" cy="23.8" r="2.2" fill={ink} />
                  <circle cx="19.25" cy="23.05" r="0.76" fill="#FFFFFF" />
                  <circle cx="29.5" cy="23.8" r="2.2" fill={ink} />
                  <circle cx="30.25" cy="23.05" r="0.76" fill="#FFFFFF" />
                </g>
              </g>
            )}

            {/* 晴空助手圆框眼镜 */}
            {preset.mood === 'glasses' && (
              <g fill="none" stroke={preset.accent} strokeWidth="1.55">
                <circle cx="18.5" cy="23.8" r="4.05" />
                <circle cx="29.5" cy="23.8" r="4.05" />
                <line x1="22.55" y1="23.8" x2="25.45" y2="23.8" />
              </g>
            )}
          </g>

          {/* 嘴巴（待机微笑、思考小 o、流式回复张合说话、庆祝大笑） */}
          <g className="av-mouth">
            {state === 'speaking' ? (
              <ellipse
                cx="24"
                cy="28.6"
                rx="2.6"
                ry="2.2"
                fill={isDarkBody ? '#FDE68A' : preset.accent}
                className="av-talk-mouth"
              />
            ) : state === 'celebrate' ? (
              <path
                d="M20.3 27.3 Q24 32.1 27.7 27.3 Z"
                fill={isDarkBody ? '#FDE68A' : preset.accent}
                stroke={strokeInk}
                strokeWidth="1.1"
                strokeLinejoin="round"
              />
            ) : isThinkingOrWorking ? (
              <ellipse
                cx="24"
                cy="28.7"
                rx="1.65"
                ry="1.35"
                fill="none"
                stroke={strokeInk}
                strokeWidth="1.7"
                className="av-think-mouth"
              />
            ) : (
              <path
                d="M20.9 27.6 Q24 30.6 27.1 27.6"
                fill="none"
                stroke={isDarkBody ? '#FDE68A' : strokeInk}
                strokeWidth="1.85"
                strokeLinecap="round"
              />
            )}
          </g>
        </g>
      </g>

      {/* 思考/工作小光点 */}
      {isThinkingOrWorking && (
        <g className="av-thought-dots">
          <circle cx="37.5" cy="11.5" r="1.7" fill={preset.accent} className="av-dot av-dot--1" />
          <circle cx="41.2" cy="7.8" r="2.2" fill={preset.accent} opacity="0.72" className="av-dot av-dot--2" />
        </g>
      )}

      {/* 庆祝 / 点击互动星光迸发 */}
      {state === 'celebrate' && (
        <g className="av-burst">
          <path
            d="M9.5 9 L10.3 11 L12.3 11.8 L10.3 12.6 L9.5 14.6 L8.7 12.6 L6.7 11.8 L8.7 11 Z"
            fill={preset.accent}
            className="av-burst-star av-burst-star--1"
          />
          <path
            d="M38.8 8 L39.6 10 L41.6 10.8 L39.6 11.6 L38.8 13.6 L38 11.6 L36 10.8 L38 10 Z"
            fill={preset.accent}
            className="av-burst-star av-burst-star--2"
          />
          <circle cx="39.5" cy="34" r="1.6" fill={preset.accent} className="av-burst-star av-burst-star--3" />
        </g>
      )}
    </svg>
  );
}

export function AgentAvatar({
  avatar,
  name = '助手',
  size = 'md',
  state = 'idle',
  animated,
  interactive = false,
  rounded = false,
  className = '',
}: AgentAvatarProps) {
  const [poked, setPoked] = useState(false);

  useEffect(() => {
    if (!poked) return;
    const timer = window.setTimeout(() => setPoked(false), 1250);
    return () => window.clearTimeout(timer);
  }, [poked]);

  const normalized = normalizeAgentAvatar(avatar);
  const isMotionOn = animated ?? size !== 'xs';
  const effectiveState: AgentAvatarState = poked ? 'celebrate' : state;
  const isPhoto = normalized === 'dabai' || isCustomAvatarImage(normalized);
  const preset = PRESET_MAP.get(normalized) ?? AGENT_AVATAR_PRESETS[0];

  const handleClick = (e: MouseEvent<HTMLSpanElement>) => {
    if (!interactive) return;
    e.stopPropagation();
    setPoked(true);
  };

  const style = {
    '--av-delay': getPhaseDelay(`${name}:${normalized}`),
    '--av-accent': isPhoto ? '#d97706' : preset.accent,
  } as CSSProperties;

  const cls = [
    'agent-avatar',
    `agent-avatar--${size}`,
    `agent-avatar--state-${effectiveState}`,
    isMotionOn ? 'agent-avatar--animated' : '',
    interactive ? 'agent-avatar--interactive' : '',
    isPhoto ? 'agent-avatar--photo' : '',
    rounded ? 'agent-avatar--round' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const showPhotoWave =
    isPhoto &&
    isMotionOn &&
    (size === 'md' || size === 'lg' || size === 'xl') &&
    (effectiveState === 'speaking' || effectiveState === 'thinking' || effectiveState === 'working');

  return (
    <span className={cls} style={style} title={interactive ? `${name}（点我互动）` : name} onClick={handleClick}>
      <span className="agent-avatar__frame">
        {normalized === 'dabai' ? (
          <img src="/avatar.jpg" alt={name} className="agent-avatar__img" />
        ) : isCustomAvatarImage(normalized) ? (
          <img src={normalized} alt={name} className="agent-avatar__img" />
        ) : (
          <PresetCharacterSvg preset={preset} state={effectiveState} />
        )}
      </span>

      {/* 照片头像的动态语音/思考微型角标 */}
      {showPhotoWave && (
        <span className={`agent-avatar__badge agent-avatar__badge--${effectiveState}`} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
    </span>
  );
}
