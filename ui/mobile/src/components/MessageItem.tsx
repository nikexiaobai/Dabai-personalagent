import { Image, StyleSheet, Text, View } from 'react-native';
import { FileText } from 'lucide-react-native';
import type { AgentProfile, Message } from '@dabai/shared';
import { colors } from '../theme';
import { AgentAvatar } from './AgentAvatar';
import { MarkdownText } from './MarkdownText';
import { ToolActivityGroup, type ActivityStep } from './ToolActivityGroup';

interface MessageItemProps {
  message: Message;
  agent?: AgentProfile | null;
  streaming?: boolean;
  groupedSteps?: ActivityStep[];
  groupRunning?: boolean;
}

export function MessageItem({
  message,
  agent,
  streaming,
  groupedSteps,
  groupRunning,
}: MessageItemProps) {
  if (message.role === 'user') {
    const modeLabel =
      message.deliveryMode === 'steer'
        ? 'Steer'
        : message.deliveryMode === 'follow_up'
          ? 'Follow-up'
          : message.deliveryMode === 'scheduled'
            ? '定时触发'
            : null;
    const attachments = message.attachments ?? [];

    return (
      <View style={styles.userRow}>
        <View style={styles.userBubble}>
          {modeLabel ? (
            <View style={styles.deliveryTag}>
              <Text style={styles.deliveryTagText}>{modeLabel}</Text>
            </View>
          ) : null}

          {attachments.length > 0 ? (
            <View style={styles.attachList}>
              {attachments.map((att) =>
                att.kind === 'image' && att.dataUrl ? (
                  <Image
                    key={att.id}
                    source={{ uri: att.dataUrl }}
                    style={styles.attachThumb}
                    resizeMode="cover"
                  />
                ) : (
                  <View key={att.id} style={styles.attachChip}>
                    <FileText size={12} color={colors.inkSecondary} />
                    <Text numberOfLines={1} style={styles.attachChipText}>
                      {att.name}
                      {att.meta ? ` · ${att.meta}` : ''}
                    </Text>
                  </View>
                ),
              )}
            </View>
          ) : null}

          {message.content ? (
            <Text selectable style={styles.userText}>
              {message.content}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }

  const stepsToShow: ActivityStep[] =
    groupedSteps ??
    (message.toolCalls?.length ? message.toolCalls.map((t) => ({ tool: t })) : []);

  if (!message.content && stepsToShow.length === 0) return null;

  return (
    <View style={styles.assistantRow}>
      <View style={styles.avatarWrap}>
        <AgentAvatar avatar={agent?.avatar ?? 'dabai'} size={28} rounded />
      </View>
      <View style={styles.assistantBody}>
        {stepsToShow.length > 0 ? (
          <ToolActivityGroup steps={stepsToShow} isRunning={groupRunning} />
        ) : null}

        {message.content ? (
          <MarkdownText content={message.content} streaming={streaming} />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: 16,
  },
  userBubble: {
    maxWidth: '86%',
    backgroundColor: colors.userBubble,
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
  },
  userText: {
    fontSize: 15,
    lineHeight: 23,
    color: colors.inkPrimary,
  },
  attachList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  attachThumb: {
    width: 112,
    height: 112,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  attachChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    maxWidth: 220,
  },
  attachChipText: {
    fontSize: 12,
    color: colors.inkSecondary,
    flexShrink: 1,
  },
  deliveryTag: {
    alignSelf: 'flex-end',
    backgroundColor: colors.accentWarmSoft,
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
  },
  deliveryTagText: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.accentWarm,
  },
  assistantRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 18,
  },
  avatarWrap: {
    marginTop: 2,
  },
  assistantBody: {
    flex: 1,
  },
});
