import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bot, Brain, CheckSquare, MessageSquare, Wrench } from 'lucide-react-native';
import { colors } from '../theme';

export type MobileTabKey = 'chat' | 'tasks' | 'agents' | 'memory' | 'tools';

interface BottomTabBarProps {
  activeTab: MobileTabKey;
  onChange: (tab: MobileTabKey) => void;
  taskDot?: 'red' | 'amber';
  unreadAgentsCount?: number;
  wechatConnected?: boolean;
}

const TABS: { key: MobileTabKey; label: string }[] = [
  { key: 'chat', label: '对话' },
  { key: 'tasks', label: '任务' },
  { key: 'agents', label: '助手' },
  { key: 'memory', label: '记忆' },
  { key: 'tools', label: '工具' },
];

export function BottomTabBar({
  activeTab,
  onChange,
  taskDot,
  unreadAgentsCount = 0,
  wechatConnected = false,
}: BottomTabBarProps) {
  const insets = useSafeAreaInsets();

  const renderIcon = (key: MobileTabKey, active: boolean) => {
    const color = active ? colors.inkPrimary : colors.inkMuted;
    const size = 19;
    if (key === 'chat') return <MessageSquare size={size} color={color} />;
    if (key === 'tasks') return <CheckSquare size={size} color={color} />;
    if (key === 'agents') return <Bot size={size} color={color} />;
    if (key === 'memory') return <Brain size={size} color={color} />;
    return <Wrench size={size} color={color} />;
  };

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 6) }]}>
      {TABS.map((t) => {
        const active = activeTab === t.key;
        return (
          <Pressable key={t.key} onPress={() => onChange(t.key)} style={styles.tab}>
            <View style={styles.iconWrap}>
              {renderIcon(t.key, active)}
              {t.key === 'tasks' && taskDot ? (
                <View
                  style={[
                    styles.dot,
                    { backgroundColor: taskDot === 'red' ? colors.danger : colors.accentWarm },
                  ]}
                />
              ) : null}
              {t.key === 'agents' && unreadAgentsCount > 0 ? (
                <View style={[styles.dot, { backgroundColor: colors.danger }]} />
              ) : null}
              {t.key === 'tools' && wechatConnected ? (
                <View style={[styles.dot, { backgroundColor: colors.wechat }]} />
              ) : null}
            </View>
            <Text style={[styles.label, active && styles.labelActive]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    paddingTop: 7,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  iconWrap: {
    position: 'relative',
    width: 24,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    position: 'absolute',
    top: -1,
    right: -3,
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.surface,
  },
  label: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  labelActive: {
    color: colors.inkPrimary,
    fontWeight: '600',
  },
});
