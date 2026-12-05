import { Image, StyleSheet, View } from 'react-native';
import Svg, { Circle, Ellipse, Path, Rect } from 'react-native-svg';
import {
  AGENT_AVATAR_PRESETS,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentAvatarPreset,
} from '@dabai/shared';
import { colors } from '../theme';

const DABAI_SOURCES: Record<string, ReturnType<typeof require>> = {
  dabai: require('../../assets/avatar.jpg'),
  'dabai-classic': require('../../assets/avatar-classic.jpg'),
  'dabai-stare': require('../../assets/avatar-stare.png'),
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
    return (
      <Image
        source={{ uri: normalized }}
        style={[styles.base, { width: size, height: size, borderRadius }]}
      />
    );
  }

  const preset = PRESET_MAP.get(normalized) ?? AGENT_AVATAR_PRESETS[0];
  const isDark = preset.mood === 'focused';
  const ink = isDark ? '#FDE68A' : '#1C1917';

  return (
    <View style={[styles.base, { width: size, height: size, borderRadius, backgroundColor: preset.bgFrom }]}>
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Rect width="48" height="48" fill={preset.bgFrom} />
        <Rect
          x="11"
          y="13"
          width="26"
          height="23.5"
          rx="11.5"
          fill={preset.body}
          stroke={preset.accent}
          strokeOpacity={isDark ? 0.4 : 0.22}
          strokeWidth="1.4"
        />
        {!isDark && (
          <>
            <Ellipse cx="15.4" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity={0.55} />
            <Ellipse cx="32.6" cy="27.4" rx="2.3" ry="1.35" fill={preset.cheek} opacity={0.55} />
          </>
        )}
        <Circle cx="18.5" cy="23.8" r="2.15" fill={ink} />
        <Circle cx="29.5" cy="23.8" r="2.15" fill={ink} />
        <Path
          d="M21 27.8 Q24 30.6 27 27.8"
          fill="none"
          stroke={ink}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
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
