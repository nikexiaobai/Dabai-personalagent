import { Image, StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from 'react-native-svg';
import {
  AGENT_AVATAR_PRESETS,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentAvatarPreset,
} from '@dabai/shared';
import { getConnectionConfig } from '../api/client';
import { colors } from '../theme';

const DABAI_SOURCES: Record<string, ReturnType<typeof require>> = {
  dabai: require('../../assets/avatar.jpg'),
  '/avatar.jpg': require('../../assets/avatar.jpg'),
  'dabai-classic': require('../../assets/avatar-classic.jpg'),
  '/avatar-classic.jpg': require('../../assets/avatar-classic.jpg'),
  'dabai-stare': require('../../assets/avatar-stare.png'),
  '/avatar-stare.png': require('../../assets/avatar-stare.png'),
};
const PRESET_MAP = new Map<string, AgentAvatarPreset>(AGENT_AVATAR_PRESETS.map((p) => [p.id, p]));

interface AgentAvatarProps {
  avatar?: string | null;
  size?: number;
  rounded?: boolean;
}

export function AgentAvatar({ avatar, size = 30, rounded = false }: AgentAvatarProps) {
  const normalized = normalizeAgentAvatar(avatar);
  const borderRadius = rounded ? size / 2 : Math.round(size * 0.3);

  if (DABAI_SOURCES[normalized]) {
    return (
      <Image
        source={DABAI_SOURCES[normalized]}
        style={[styles.base, { width: size, height: size, borderRadius }]}
      />
    );
  }

  if (isCustomAvatarImage(normalized)) {
    const resolvedUri = normalized.startsWith('/')
      ? `${getConnectionConfig().baseUrl}${normalized}`
      : normalized;
    return (
      <Image
        source={{ uri: resolvedUri }}
        style={[styles.base, { width: size, height: size, borderRadius }]}
      />
    );
  }

  const preset = PRESET_MAP.get(normalized) ?? AGENT_AVATAR_PRESETS[0];
  const isDarkBody = preset.mood === 'focused';
  const ink = isDarkBody ? '#FDE68A' : '#1C1917';
  const strokeInk = isDarkBody ? '#F59E0B' : '#1C1917';

  return (
    <View style={[styles.base, { width: size, height: size, borderRadius, backgroundColor: preset.bgFrom }]}>
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Defs>
          <LinearGradient id="avBg" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor={preset.bgFrom} />
            <Stop offset="100%" stopColor={preset.bgTo} />
          </LinearGradient>
        </Defs>

        <Rect width="48" height="48" fill="url(#avBg)" />
        <Ellipse cx="24" cy="9" rx="18" ry="9" fill="#FFFFFF" opacity={0.28} />
        <Ellipse cx="24" cy="40" rx="11.5" ry="2.5" fill={preset.accent} opacity={0.16} />

        {preset.mood === 'cheerful' && (
          <>
            <Line x1="24" y1="13.5" x2="24" y2="9.8" stroke={preset.accent} strokeWidth="2" strokeLinecap="round" />
            <Circle cx="24" cy="8.2" r="2.3" fill={preset.accent} />
          </>
        )}

        {preset.mood === 'sprout' && (
          <>
            <Path d="M24 13.5 V9.5" stroke={preset.accent} strokeWidth="1.9" strokeLinecap="round" />
            <Path d="M24 10 C21.2 6.8 17.8 7.6 18.6 10.6 C19.4 12.2 22.2 11.8 24 10 Z" fill={preset.accent} />
            <Path d="M24 10.2 C26.6 7.4 29.8 8.2 29 10.9 C28.2 12.4 25.6 11.8 24 10.2 Z" fill={preset.accent} opacity={0.82} />
          </>
        )}

        {preset.mood === 'calm' && (
          <Path
            d="M35.5 7.5 L36.4 9.7 L38.6 10.6 L36.4 11.5 L35.5 13.7 L34.6 11.5 L32.4 10.6 L34.6 9.7 Z"
            fill={preset.accent}
            opacity={0.85}
          />
        )}

        {preset.mood === 'headset' && (
          <>
            <Path
              d="M11.5 23 C11.5 13.5 16.5 9.2 24 9.2 C31.5 9.2 36.5 13.5 36.5 23"
              fill="none"
              stroke={preset.accent}
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <Rect x="8.2" y="20" width="3.6" height="9" rx="1.8" fill={preset.accent} />
            <Rect x="36.2" y="20" width="3.6" height="9" rx="1.8" fill={preset.accent} />
          </>
        )}

        {preset.mood === 'gentle' && (
          <>
            <Circle cx="15.5" cy="14" r="3.4" fill={preset.body} stroke={preset.accent} strokeOpacity={0.22} strokeWidth="1.1" />
            <Circle cx="32.5" cy="14" r="3.4" fill={preset.body} stroke={preset.accent} strokeOpacity={0.22} strokeWidth="1.1" />
          </>
        )}

        <Rect
          x="11"
          y="13"
          width="26"
          height="23.5"
          rx="11.5"
          fill={preset.body}
          stroke={preset.accent}
          strokeOpacity={isDarkBody ? 0.35 : 0.2}
          strokeWidth="1.2"
        />

        {!isDarkBody && (
          <>
            <Ellipse cx="15.4" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity={0.52} />
            <Ellipse cx="32.6" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity={0.52} />
          </>
        )}

        {preset.mood === 'calm' ? (
          <>
            <Path d="M16.2 24.4 Q18.5 21.8 20.8 24.4" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
            <Path d="M27.2 24.4 Q29.5 21.8 31.8 24.4" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
          </>
        ) : preset.mood === 'wink' ? (
          <>
            <Path d="M16.2 24.2 Q18.5 22 20.8 24.2" fill="none" stroke={strokeInk} strokeWidth="2.1" strokeLinecap="round" />
            <Circle cx="29.5" cy="23.8" r="2.2" fill={ink} />
            <Circle cx="30.2" cy="23.1" r="0.75" fill="#FFFFFF" />
          </>
        ) : (
          <>
            <Circle cx="18.5" cy="23.8" r="2.15" fill={ink} />
            <Circle cx="19.2" cy="23.1" r="0.72" fill="#FFFFFF" />
            <Circle cx="29.5" cy="23.8" r="2.15" fill={ink} />
            <Circle cx="30.2" cy="23.1" r="0.72" fill="#FFFFFF" />
          </>
        )}

        {preset.mood === 'glasses' && (
          <G fill="none" stroke={preset.accent} strokeWidth="1.55">
            <Circle cx="18.5" cy="23.8" r="4" />
            <Circle cx="29.5" cy="23.8" r="4" />
            <Line x1="22.5" y1="23.8" x2="25.5" y2="23.8" />
          </G>
        )}

        {preset.mood === 'focused' ? (
          <Path d="M21.4 28.4 Q24 29.8 26.6 28.4" fill="none" stroke="#FDE68A" strokeWidth="1.75" strokeLinecap="round" />
        ) : (
          <Path d="M21 27.6 Q24 30.6 27 27.6" fill="none" stroke={strokeInk} strokeWidth="1.85" strokeLinecap="round" />
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
});
