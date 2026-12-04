import { useEffect, useId, useState, type CSSProperties, type MouseEvent } from 'react';
import {
  AGENT_AVATAR_PRESETS,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentAvatarPreset,
} from '@dabai/shared';
import './AssistantScene.scss';

export type AssistantSceneState =
  | 'idle'
  | 'listening'
  | 'typing'
  | 'reading'
  | 'speaking'
  | 'celebrate';

export type AssistantSceneSize = 'sm' | 'md' | 'lg';

interface AssistantSceneProps {
  avatar?: string | null;
  name?: string;
  state?: AssistantSceneState;
  size?: AssistantSceneSize;
  interactive?: boolean;
  className?: string;
}

const PRESET_MAP = new Map<string, AgentAvatarPreset>(AGENT_AVATAR_PRESETS.map((p) => [p.id, p]));

function getPhaseDelay(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 1000;
  }
  return `-${((hash % 30) * 0.1).toFixed(1)}s`;
}

export function AssistantScene({
  avatar,
  name = '助手',
  state = 'idle',
  size = 'md',
  interactive = false,
  className = '',
}: AssistantSceneProps) {
  const [poked, setPoked] = useState(false);
  const uid = useId().replace(/:/g, '');

  useEffect(() => {
    if (!poked) return;
    const timer = window.setTimeout(() => setPoked(false), 1500);
    return () => window.clearTimeout(timer);
  }, [poked]);

  const normalized = normalizeAgentAvatar(avatar);
  const isDabai = normalized === 'dabai';
  const isPhoto = isDabai || isCustomAvatarImage(normalized);
  const preset = PRESET_MAP.get(normalized) ?? AGENT_AVATAR_PRESETS[0];
  const effectiveState: AssistantSceneState = poked ? 'celebrate' : state;

  const bgFrom = isDabai ? '#FEF3C7' : isPhoto ? '#F5F2EB' : preset.bgFrom;
  const bgTo = isDabai ? '#FDE68A' : isPhoto ? '#EAE4D8' : preset.bgTo;
  const accent = isDabai ? '#D97706' : isPhoto ? '#78716C' : preset.accent;
  const isDarkBody = !isPhoto && preset.mood === 'focused';
  const pawFill = isDabai ? '#57534E' : isPhoto ? '#FFFDF9' : isDarkBody ? '#44403C' : preset.body;
  const pawStroke = isDabai ? '#44403C' : accent;
  const ink = isDarkBody ? '#FDE68A' : '#1C1917';
  const strokeInk = isDarkBody ? '#F59E0B' : '#1C1917';

  const bgId = `sc-bg-${uid}`;
  const bodyId = `sc-body-${uid}`;
  const screenId = `sc-scr-${uid}`;
  const clipId = `sc-clip-${uid}`;

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!interactive) return;
    e.stopPropagation();
    setPoked(true);
  };

  const style = {
    '--sc-delay': getPhaseDelay(`${name}:${normalized}`),
    '--sc-accent': accent,
  } as CSSProperties;

  const cls = [
    'assistant-scene',
    `assistant-scene--${size}`,
    `assistant-scene--${effectiveState}`,
    interactive ? 'assistant-scene--interactive' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const isTyping = effectiveState === 'typing';
  const isReading = effectiveState === 'reading';
  const isSpeaking = effectiveState === 'speaking';
  const isCelebrate = effectiveState === 'celebrate';
  const isListening = effectiveState === 'listening';
  const isIdle = effectiveState === 'idle';
  const isHappyEyes = isCelebrate || (!isPhoto && preset.mood === 'calm' && isIdle);

  return (
    <div
      className={cls}
      style={style}
      title={interactive ? `${name}（点我互动）` : name}
      onClick={handleClick}
    >
      <svg viewBox="0 0 140 108" className="assistant-scene__svg" aria-hidden="true">
        <defs>
          <radialGradient id={bgId} cx="35%" cy="22%" r="85%">
            <stop offset="0%" stopColor={bgFrom} />
            <stop offset="100%" stopColor={bgTo} />
          </radialGradient>
          <radialGradient id={bodyId} cx="38%" cy="28%" r="72%">
            <stop offset="0%" stopColor={isDarkBody ? '#57534E' : '#FFFFFF'} />
            <stop offset="68%" stopColor={preset.body} />
            <stop offset="100%" stopColor={isDarkBody ? '#1C1917' : bgFrom} />
          </radialGradient>
          <linearGradient id={screenId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#1E293B" />
            <stop offset="100%" stopColor="#0F172A" />
          </linearGradient>
          <clipPath id={clipId}>
            <circle cx="70" cy="52" r="23.5" />
          </clipPath>
        </defs>

        {/* 柔和场景背景 */}
        <rect width="140" height="108" rx="20" fill={`url(#${bgId})`} />
        <ellipse cx="70" cy="14" rx="52" ry="18" fill="#FFFFFF" opacity="0.34" />

        {/* 桌面投影/工作台面 */}
        <ellipse cx="70" cy="94" rx="54" ry="9.5" fill={accent} opacity="0.12" className="sc-desk-shadow" />
        {(isTyping || isReading || isListening) && (
          <rect
            x="16"
            y="84"
            width="108"
            height="14"
            rx="7"
            fill="#FFFFFF"
            opacity="0.62"
            stroke={accent}
            strokeOpacity="0.14"
            strokeWidth="1"
          />
        )}

        {/* 电脑屏幕柔光氛围（敲键盘时照亮桌面与小助手） */}
        {isTyping && (
          <ellipse cx="52" cy="60" rx="34" ry="24" fill="#38BDF8" opacity="0.14" className="sc-screen-glow" />
        )}

        {/* 倾听声波弧线 */}
        {isListening && (
          <g className="sc-listen-waves" fill="none" stroke={accent} strokeWidth="1.6" strokeLinecap="round">
            <path d="M36 46 Q31 52 36 58" opacity="0.55" />
            <path d="M30 42 Q23 52 30 62" opacity="0.28" />
            <path d="M104 46 Q109 52 104 58" opacity="0.55" />
            <path d="M110 42 Q117 52 110 62" opacity="0.28" />
          </g>
        )}

        {/* ==================== 角色本体 ==================== */}
        <g className="sc-char">
          {isPhoto ? (
            <g className="sc-photo-char">
              <circle
                cx="70"
                cy="52"
                r="25"
                fill="#FFFFFF"
                opacity="0.92"
                stroke={accent}
                strokeOpacity="0.28"
                strokeWidth="1.5"
              />
              <image
                href={isDabai ? '/avatar.jpg' : normalized}
                x="46"
                y="28"
                width="48"
                height="48"
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#${clipId})`}
              />
            </g>
          ) : (
            <>
              {/* 角色头饰（随动作二次摆动） */}
              <g className="sc-accessory">
                {preset.mood === 'cheerful' && (
                  <>
                    <line x1="70" y1="25" x2="70" y2="17.5" stroke={accent} strokeWidth="2.4" strokeLinecap="round" />
                    <circle cx="70" cy="15.2" r="3.4" fill={accent} />
                    <circle cx="68.8" cy="14.1" r="1" fill="#FFFFFF" opacity="0.88" />
                  </>
                )}

                {preset.mood === 'sprout' && (
                  <>
                    <path d="M70 25.5 V18" stroke={accent} strokeWidth="2.3" strokeLinecap="round" />
                    <path d="M70 19.2 C64.5 13.4 58.8 15 60.5 20.2 C62 23 66.8 22.2 70 19.2 Z" fill={accent} />
                    <path
                      d="M70 19.6 C74.8 14.4 80.2 15.8 78.6 20.6 C77.1 23.2 72.8 22.3 70 19.6 Z"
                      fill={accent}
                      opacity="0.82"
                    />
                  </>
                )}

                {preset.mood === 'calm' && (
                  <path
                    d="M93 15 L94.4 18.8 L98.2 20.2 L94.4 21.6 L93 25.4 L91.6 21.6 L87.8 20.2 L91.6 18.8 Z"
                    fill={accent}
                    className="sc-twinkle"
                  />
                )}

                {preset.mood === 'headset' && (
                  <>
                    <path
                      d="M44 49 C44 29 54 20.5 70 20.5 C86 20.5 96 29 96 49"
                      fill="none"
                      stroke={accent}
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                    <rect x="40" y="42" width="5.5" height="14" rx="2.75" fill={accent} />
                    <rect x="94.5" y="42" width="5.5" height="14" rx="2.75" fill={accent} />
                    <circle cx="97.2" cy="49" r="1.2" fill="#FFFFFF" opacity="0.85" />
                  </>
                )}

                {preset.mood === 'gentle' && (
                  <>
                    <circle
                      cx="52.5"
                      cy="28"
                      r="6.2"
                      fill={preset.body}
                      stroke={accent}
                      strokeOpacity="0.22"
                      strokeWidth="1.4"
                    />
                    <circle cx="52.5" cy="28" r="3.1" fill={preset.cheek} opacity="0.38" />
                    <circle
                      cx="87.5"
                      cy="28"
                      r="6.2"
                      fill={preset.body}
                      stroke={accent}
                      strokeOpacity="0.22"
                      strokeWidth="1.4"
                    />
                    <circle cx="87.5" cy="28" r="3.1" fill={preset.cheek} opacity="0.38" />
                  </>
                )}
              </g>

              {/* 毛绒蛋形身体（参考 Jolly 柔软圆润轮廓） */}
              <path
                d="M70 24 C86.5 24 96.5 36.5 96.5 55 C96.5 72.5 85.5 83.5 70 83.5 C54.5 83.5 43.5 72.5 43.5 55 C43.5 36.5 53.5 24 70 24 Z"
                fill={`url(#${bodyId})`}
                stroke={accent}
                strokeOpacity={isDarkBody ? '0.45' : '0.24'}
                strokeWidth="1.5"
              />

              {/* 额头柔光高光 */}
              <ellipse
                cx="61"
                cy="33"
                rx="8.5"
                ry="3.4"
                fill="#FFFFFF"
                opacity={isDarkBody ? '0.15' : '0.72'}
                transform="rotate(-14 61 33)"
              />

              {/* 面部表情层 */}
              <g className="sc-face">
                {!isDarkBody && (
                  <g className="sc-cheeks">
                    <ellipse cx="54.2" cy="56.2" rx="4.2" ry="2.3" fill={preset.cheek} opacity="0.62" />
                    <ellipse cx="85.8" cy="56.2" rx="4.2" ry="2.3" fill={preset.cheek} opacity="0.62" />
                  </g>
                )}

                {/* 眼睛 */}
                <g className="sc-eyes">
                  {isHappyEyes ? (
                    <>
                      <path
                        d="M56.5 50.5 Q60.8 45.8 65 50.5"
                        fill="none"
                        stroke={strokeInk}
                        strokeWidth="2.8"
                        strokeLinecap="round"
                      />
                      <path
                        d="M75 50.5 Q79.2 45.8 83.5 50.5"
                        fill="none"
                        stroke={strokeInk}
                        strokeWidth="2.8"
                        strokeLinecap="round"
                      />
                    </>
                  ) : preset.mood === 'wink' && isIdle ? (
                    <>
                      <path
                        d="M56.8 50 Q60.8 46.2 64.8 50"
                        fill="none"
                        stroke={strokeInk}
                        strokeWidth="2.7"
                        strokeLinecap="round"
                      />
                      <g className="sc-blink">
                        <circle cx="79.2" cy="49.5" r="3.4" fill={ink} />
                        <circle cx="80.3" cy="48.2" r="1.15" fill="#FFFFFF" />
                      </g>
                    </>
                  ) : (
                    <g className="sc-blink">
                      <g className="sc-pupils">
                        <circle cx="60.8" cy="49.5" r="3.35" fill={ink} />
                        <circle cx="61.9" cy="48.2" r="1.15" fill="#FFFFFF" />
                        <circle cx="79.2" cy="49.5" r="3.35" fill={ink} />
                        <circle cx="80.3" cy="48.2" r="1.15" fill="#FFFFFF" />
                      </g>
                    </g>
                  )}

                  {preset.mood === 'glasses' && (
                    <g fill="none" stroke={accent} strokeWidth="2">
                      <circle cx="60.8" cy="49.5" r="6.2" />
                      <circle cx="79.2" cy="49.5" r="6.2" />
                      <line x1="67" y1="49.5" x2="73" y2="49.5" />
                    </g>
                  )}
                </g>

                {/* 嘴巴 */}
                <g className="sc-mouth">
                  {isSpeaking ? (
                    <ellipse
                      cx="70"
                      cy="57.5"
                      rx="4.2"
                      ry="3.4"
                      fill={isDarkBody ? '#FDE68A' : accent}
                      className="sc-talk-mouth"
                    />
                  ) : isCelebrate ? (
                    <path
                      d="M64 55.6 Q70 63.4 76 55.6 Z"
                      fill={isDarkBody ? '#FDE68A' : accent}
                      stroke={strokeInk}
                      strokeWidth="1.4"
                      strokeLinejoin="round"
                    />
                  ) : isTyping ? (
                    <path
                      d="M66.2 57 Q70 59.5 73.8 57"
                      fill="none"
                      stroke={isDarkBody ? '#FDE68A' : strokeInk}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  ) : isReading ? (
                    <ellipse
                      cx="70"
                      cy="57.8"
                      rx="2.3"
                      ry="1.8"
                      fill="none"
                      stroke={strokeInk}
                      strokeWidth="2"
                    />
                  ) : (
                    <path
                      d="M64.8 56 Q70 60.8 75.2 56"
                      fill="none"
                      stroke={isDarkBody ? '#FDE68A' : strokeInk}
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                  )}
                </g>
              </g>
            </>
          )}
        </g>

        {/* ==================== 场景道具与双手动作层 ==================== */}

        {/* 场景 1：待机 · 捧热咖啡杯微微摇晃冒热气 */}
        {isIdle && (
          <g className="sc-prop-idle">
            {/* 左手轻放 */}
            <ellipse
              cx="47"
              cy="73"
              rx="6.2"
              ry="4.8"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.32"
              strokeWidth="1.3"
              transform="rotate(-14 47 73)"
            />
            {/* 热咖啡杯 */}
            <g className="sc-mug">
              <path
                d="M90 61 Q92 56.5 90 52"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="1.8"
                strokeLinecap="round"
                className="sc-steam sc-steam--1"
              />
              <path
                d="M96 60 Q98 55 96 50"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="1.6"
                strokeLinecap="round"
                className="sc-steam sc-steam--2"
              />
              <path
                d="M100 68 C104.5 68 104.5 75.5 100 75.5"
                fill="none"
                stroke={accent}
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <rect
                x="85"
                y="64"
                width="15.5"
                height="15.5"
                rx="4.2"
                fill="#FFFFFF"
                stroke={accent}
                strokeOpacity="0.45"
                strokeWidth="1.4"
              />
              <rect x="87.5" y="66.5" width="10.5" height="3.2" rx="1.6" fill={accent} opacity="0.28" />
              {/* 右手捧杯 */}
              <ellipse
                cx="86"
                cy="74"
                rx="5.6"
                ry="4.4"
                fill={pawFill}
                stroke={pawStroke}
                strokeOpacity="0.35"
                strokeWidth="1.3"
                transform="rotate(14 86 74)"
              />
            </g>
          </g>
        )}

        {/* 场景 2：倾听 · 双手扶桌前倾认真看你打字 */}
        {isListening && (
          <g className="sc-prop-listen">
            <ellipse
              cx="53"
              cy="83.5"
              rx="6.6"
              ry="4.5"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.4"
              className="sc-listen-hand-l"
            />
            <ellipse
              cx="87"
              cy="83.5"
              rx="6.6"
              ry="4.5"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.4"
              className="sc-listen-hand-r"
            />
          </g>
        )}

        {/* 场景 3：核心招牌动画 · 在电脑前双手疯狂敲键盘！ */}
        {isTyping && (
          <g className="sc-prop-typing">
            {/* 左侧发光电脑显示器（滚动代码行） */}
            <g className="sc-monitor">
              <rect x="26" y="77" width="8" height="7" rx="1.5" fill="#94A3B8" />
              <rect x="20" y="82.5" width="20" height="3.2" rx="1.6" fill="#CBD5E1" />
              <rect
                x="11"
                y="45"
                width="36"
                height="33"
                rx="5.5"
                fill="#E2E8F0"
                stroke="#94A3B8"
                strokeWidth="1.3"
              />
              <rect x="14" y="48" width="30" height="25.5" rx="3.2" fill={`url(#${screenId})`} />
              {/* 屏幕上滚动的代码条 */}
              <rect x="17" y="52" width="15" height="2.4" rx="1.2" fill="#38BDF8" className="sc-code sc-code--1" />
              <rect x="17" y="57.2" width="21" height="2.4" rx="1.2" fill="#FBBF24" className="sc-code sc-code--2" />
              <rect x="17" y="62.4" width="12" height="2.4" rx="1.2" fill="#34D399" className="sc-code sc-code--3" />
              <rect x="17" y="67.6" width="18" height="2.4" rx="1.2" fill="#A78BFA" className="sc-code sc-code--4" />
              {/* 闪烁输入光标 */}
              <rect x="37" y="67.2" width="2" height="3.4" rx="0.8" fill="#F8FAFC" className="sc-cursor" />
            </g>

            {/* 屏幕上方飘出的代码/灵感小火花 */}
            <g className="sc-sparks">
              <circle cx="24" cy="37" r="2" fill="#38BDF8" className="sc-spark sc-spark--1" />
              <circle cx="35" cy="33" r="1.7" fill={accent} className="sc-spark sc-spark--2" />
              <path
                d="M112 31 L113.2 34 L116.2 35.2 L113.2 36.4 L112 39.4 L110.8 36.4 L107.8 35.2 L110.8 34 Z"
                fill={accent}
                className="sc-spark sc-spark--3"
              />
            </g>

            {/* 前景倾斜键盘底座 + 独立跳动按键 */}
            <g className="sc-keyboard">
              <path
                d="M52 75 L112 75 L117 90.5 Q117.5 92.5 115 92.5 L49 92.5 Q46.5 92.5 47 90.5 Z"
                fill="#F8FAFC"
                stroke="#94A3B8"
                strokeWidth="1.4"
              />
              {/* 第 1 排按键 */}
              <rect x="54.5" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--a" />
              <rect x="64" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--b" />
              <rect x="73.5" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--a" />
              <rect x="83" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--c" />
              <rect x="92.5" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--b" />
              <rect x="102" y="77.8" width="7.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--c" />
              {/* 第 2 排按键 + 空格键 */}
              <rect x="53" y="83" width="8.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--c" />
              <rect x="63.5" y="83" width="8.5" height="3.5" rx="1.2" fill="#CBD5E1" className="sc-key sc-key--a" />
              <rect x="74" y="83" width="23" height="3.5" rx="1.4" fill="#94A3B8" className="sc-key sc-key--space" />
              <rect x="99" y="83" width="11.5" height="3.5" rx="1.2" fill={accent} opacity="0.72" className="sc-key sc-key--b" />
            </g>

            {/* 双手左右交替快速敲击键盘 + 敲击动效小弧线 */}
            <g className="sc-hand-l">
              <path d="M55 68 L52 64 M62 67 L62 62" stroke={accent} strokeWidth="1.5" strokeLinecap="round" className="sc-tap-mark" />
              <ellipse
                cx="64"
                cy="75.5"
                rx="7.2"
                ry="5.1"
                fill={pawFill}
                stroke={pawStroke}
                strokeOpacity="0.4"
                strokeWidth="1.4"
                transform="rotate(-12 64 75.5)"
              />
            </g>
            <g className="sc-hand-r">
              <path d="M101 68 L104 64 M94 67 L94 62" stroke={accent} strokeWidth="1.5" strokeLinecap="round" className="sc-tap-mark" />
              <ellipse
                cx="94"
                cy="75.5"
                rx="7.2"
                ry="5.1"
                fill={pawFill}
                stroke={pawStroke}
                strokeOpacity="0.4"
                strokeWidth="1.4"
                transform="rotate(12 94 75.5)"
              />
            </g>
          </g>
        )}

        {/* 场景 4：查资料 / 翻记忆 · 翻开笔记本 + 手持放大镜来回扫视 */}
        {isReading && (
          <g className="sc-prop-reading">
            {/* 摊开的笔记本 */}
            <g className="sc-book">
              <path
                d="M42 74 Q56 71 70 76 Q84 71 98 74 L101 91 Q85 88 70 92 Q55 88 39 91 Z"
                fill="#FFFDF9"
                stroke={accent}
                strokeOpacity="0.4"
                strokeWidth="1.4"
              />
              <line x1="70" y1="76" x2="70" y2="92" stroke={accent} strokeOpacity="0.28" strokeWidth="1.3" />
              <line x1="48" y1="79" x2="64" y2="79.8" stroke="#A8A29E" strokeWidth="1.4" strokeLinecap="round" />
              <line x1="47" y1="83.5" x2="63" y2="84.3" stroke="#A8A29E" strokeWidth="1.4" strokeLinecap="round" />
              <line x1="76" y1="79.8" x2="92" y2="79" stroke="#A8A29E" strokeWidth="1.4" strokeLinecap="round" />
              <line x1="76" y1="84.3" x2="90" y2="83.5" stroke="#A8A29E" strokeWidth="1.4" strokeLinecap="round" />
            </g>
            {/* 左手扶书 */}
            <ellipse
              cx="45"
              cy="81"
              rx="6"
              ry="4.5"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.3"
              transform="rotate(-14 45 81)"
            />
            {/* 右手拿放大镜扫视 */}
            <g className="sc-magnifier">
              <line x1="87" y1="76" x2="95" y2="84" stroke="#78716C" strokeWidth="3.2" strokeLinecap="round" />
              <circle cx="80" cy="69" r="9.2" fill="#E0F2FE" fillOpacity="0.55" stroke={accent} strokeWidth="2.3" />
              <path d="M75.5 65.5 Q78 63.2 81.5 64" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
              <ellipse
                cx="95"
                cy="81"
                rx="5.8"
                ry="4.4"
                fill={pawFill}
                stroke={pawStroke}
                strokeOpacity="0.35"
                strokeWidth="1.3"
                transform="rotate(20 95 81)"
              />
            </g>
          </g>
        )}

        {/* 场景 5：回复中 · 双手开心比划 + 漂浮对话气泡 */}
        {isSpeaking && (
          <g className="sc-prop-speaking">
            <ellipse
              cx="42"
              cy="68"
              rx="6.4"
              ry="4.8"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.3"
              className="sc-speak-hand-l"
            />
            <ellipse
              cx="98"
              cy="68"
              rx="6.4"
              ry="4.8"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.3"
              className="sc-speak-hand-r"
            />
            {/* 右上角浮动对话气泡 */}
            <g className="sc-speech-bubble">
              <rect
                x="98"
                y="16"
                width="30"
                height="20"
                rx="9"
                fill="#FFFFFF"
                stroke={accent}
                strokeOpacity="0.35"
                strokeWidth="1.3"
              />
              <path d="M104 35 L100 41 L110 36 Z" fill="#FFFFFF" />
              <circle cx="107" cy="26" r="2" fill={accent} className="sc-bdot sc-bdot--1" />
              <circle cx="113" cy="26" r="2" fill={accent} className="sc-bdot sc-bdot--2" />
              <circle cx="119" cy="26" r="2" fill={accent} className="sc-bdot sc-bdot--3" />
            </g>
          </g>
        )}

        {/* 场景 6：完成 / 摸头互动 · 双手高举欢呼 + 彩带星光撒花 */}
        {isCelebrate && (
          <g className="sc-prop-celebrate">
            <ellipse
              cx="42"
              cy="40"
              rx="6.5"
              ry="4.8"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.4"
              className="sc-cheer-hand-l"
            />
            <ellipse
              cx="98"
              cy="40"
              rx="6.5"
              ry="4.8"
              fill={pawFill}
              stroke={pawStroke}
              strokeOpacity="0.35"
              strokeWidth="1.4"
              className="sc-cheer-hand-r"
            />
            <g className="sc-confetti">
              <path
                d="M24 20 L25.5 24 L29.5 25.5 L25.5 27 L24 31 L22.5 27 L18.5 25.5 L22.5 24 Z"
                fill={accent}
                className="sc-pop sc-pop--1"
              />
              <path
                d="M116 18 L117.5 22 L121.5 23.5 L117.5 25 L116 29 L114.5 25 L110.5 23.5 L114.5 22 Z"
                fill="#F59E0B"
                className="sc-pop sc-pop--2"
              />
              <circle cx="31" cy="54" r="2.6" fill="#FB7185" className="sc-pop sc-pop--3" />
              <circle cx="112" cy="56" r="2.6" fill="#38BDF8" className="sc-pop sc-pop--2" />
              <rect x="26" y="72" width="4.5" height="4.5" rx="1.2" fill="#34D399" className="sc-pop sc-pop--1" />
              <rect x="108" y="72" width="4.5" height="4.5" rx="1.2" fill="#A78BFA" className="sc-pop sc-pop--3" />
            </g>
          </g>
        )}
      </svg>
    </div>
  );
}
