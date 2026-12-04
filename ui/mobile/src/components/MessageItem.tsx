import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react-native';
import type { AgentProfile, Message, ToolCallRecord } from '@dabai/shared';
import { colors } from '../theme';
import { AgentAvatar } from './AgentAvatar';

function ToolChip({ tool }: { tool: ToolCallRecord }) {
  const [open, setOpen] = useState(false);
  const statusText =
    tool.status === 'running'
      ? '执行中...'
      : tool.status === 'awaiting_approval'
        ? '待审批'
        : tool.status === 'rejected'
          ? '已拒绝'
          : tool.durationMs !== undefined
            ? `${tool.durationMs}ms`
            : tool.status;

  return (
    <View style={styles.tool}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.toolHead}>
        <View style={styles.toolLeft}>
          {open ? (
            <ChevronDown size={13} color={colors.inkSecondary} />
          ) : (
            <ChevronRight size={13} color={colors.inkSecondary} />
          )}
          {tool.status === 'running' ? (
            <ActivityIndicator size="small" color={colors.accentWarm} style={{ transform: [{ scale: 0.7 }] }} />
          ) : (
            <Wrench size={13} color={colors.inkSecondary} />
          )}
          <Text style={styles.toolName} numberOfLines={1}>
            {tool.name}
          </Text>
        </View>
        <Text style={styles.toolMeta}>{statusText}</Text>
      </Pressable>

      {open && (
        <View style={styles.toolBody}>
          {Object.keys(tool.args).length > 0 && (
            <Text selectable style={styles.toolCode}>
              {JSON.stringify(tool.args, null, 2)}
            </Text>
          )}
          {tool.result ? (
            <Text selectable style={styles.toolCode}>
              {tool.result}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

interface MessageItemProps {
  message: Message;
  agent?: AgentProfile | null;
  streaming?: boolean;
}

export function MessageItem({ message, agent, streaming }: MessageItemProps) {
  if (message.role === 'user') {
    const modeLabel =
      message.deliveryMode === 'steer'
        ? 'Steer'
        : message.deliveryMode === 'follow_up'
          ? 'Follow-up'
          : message.deliveryMode === 'scheduled'
            ? '定时触发'
            : null;
    return (
      <View style={styles.userRow}>
        <View style={styles.userBubble}>
          {modeLabel && (
            <View style={styles.deliveryTag}>
              <Text style={styles.deliveryTagText}>{modeLabel}</Text>
            </View>
          )}
          <Text selectable style={styles.userText}>
            {message.content}
          </Text>
        </View>
      </View>
    );
  }

  if (!message.content && !message.toolCalls?.length) return null;

  return (
    <View style={styles.assistantRow}>
      <View style={styles.avatarWrap}>
        <AgentAvatar avatar={agent?.avatar ?? 'dabai'} size={28} rounded />
      </View>
      <View style={styles.assistantBody}>
        {message.toolCalls?.length ? (
          <View style={styles.toolList}>
            {message.toolCalls.map((t) => (
              <ToolChip key={t.id} tool={t} />
            ))}
          </View>
        ) : null}

        {message.content ? (
          <Text selectable style={styles.assistantText}>
            {message.content}
            {streaming ? <Text style={styles.caret}> ▍</Text> : null}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: 18,
  },
  userBubble: {
    maxWidth: '84%',
    backgroundColor: colors.userBubble,
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  userText: {
    fontSize: 15,
    lineHeight: 23,
    color: colors.inkPrimary,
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
    marginBottom: 20,
  },
  avatarWrap: {
    marginTop: 2,
  },
  assistantBody: {
    flex: 1,
  },
  assistantText: {
    fontSize: 15,
    lineHeight: 24,
    color: colors.inkPrimary,
  },
  caret: {
    color: colors.accentWarm,
  },
  toolList: {
    gap: 6,
    marginBottom: 8,
  },
  tool: {
    backgroundColor: 'rgba(28, 25, 23, 0.035)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    overflow: 'hidden',
  },
  toolHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 8,
  },
  toolLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  toolName: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkPrimary,
    fontFamily: 'monospace',
  },
  toolMeta: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  toolBody: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  toolCode: {
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.inkSecondary,
    fontFamily: 'monospace',
  },
});
