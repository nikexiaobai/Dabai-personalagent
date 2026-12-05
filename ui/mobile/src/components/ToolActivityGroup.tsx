import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronDown, ChevronRight, CircleAlert, ShieldAlert } from 'lucide-react-native';
import type { ToolCallRecord } from '@dabai/shared';
import { colors } from '../theme';
import { describeToolStep, RISK_META } from '../utils/toolLabels';

export interface ActivityStep {
  tool: ToolCallRecord;
  thought?: string;
}

interface ToolActivityGroupProps {
  steps: ActivityStep[];
  isRunning?: boolean;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ToolActivityGroup({ steps, isRunning }: ToolActivityGroupProps) {
  const [expanded, setExpanded] = useState(false);
  const [expandedDetailId, setExpandedDetailId] = useState<string | null>(null);

  if (!steps.length) return null;

  const runningStep = steps.find((s) => s.tool.status === 'running');
  const awaitingStep = steps.find((s) => s.tool.status === 'awaiting_approval');
  const errorCount = steps.filter((s) => s.tool.status === 'error' || s.tool.status === 'rejected').length;
  const totalMs = steps.reduce((acc, s) => acc + (s.tool.durationMs ?? 0), 0);

  let headline = `已完成 ${steps.length} 步操作`;
  if (awaitingStep) {
    headline = `等待确认：${describeToolStep(awaitingStep.tool).label}`;
  } else if (runningStep || isRunning) {
    const active = runningStep ?? steps[steps.length - 1];
    const desc = describeToolStep(active.tool);
    headline = `正在${desc.label}${desc.detail ? ` · ${desc.detail}` : ''}...`;
  } else if (errorCount > 0) {
    headline = `已完成 ${steps.length} 步操作（含 ${errorCount} 次重试/异常）`;
  }

  return (
    <View style={styles.root}>
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        style={({ pressed }) => [styles.summaryPill, pressed && { opacity: 0.78 }]}
      >
        <View style={styles.summaryLeft}>
          {awaitingStep ? (
            <ShieldAlert size={13} color={colors.accentWarm} />
          ) : runningStep || isRunning ? (
            <ActivityIndicator size="small" color={colors.accentWarm} style={styles.miniSpinner} />
          ) : errorCount > 0 ? (
            <CircleAlert size={13} color={colors.accentWarm} />
          ) : (
            <Check size={13} color={colors.online} />
          )}
          <Text numberOfLines={1} style={styles.summaryText}>
            {headline}
          </Text>
          {totalMs > 0 && !runningStep && !isRunning ? (
            <Text style={styles.durationText}>{formatDuration(totalMs)}</Text>
          ) : null}
        </View>
        {expanded ? (
          <ChevronDown size={14} color={colors.inkMuted} />
        ) : (
          <ChevronRight size={14} color={colors.inkMuted} />
        )}
      </Pressable>

      {expanded ? (
        <View style={styles.timeline}>
          {steps.map(({ tool, thought }) => {
            const desc = describeToolStep(tool);
            const detailOpen = expandedDetailId === tool.id;
            const risk = tool.riskTier ? RISK_META[tool.riskTier] : null;
            const hasDetails = Object.keys(tool.args ?? {}).length > 0 || Boolean(tool.result);

            return (
              <View key={tool.id} style={styles.stepCard}>
                {thought ? (
                  <Text numberOfLines={2} style={styles.thoughtText}>
                    {thought}
                  </Text>
                ) : null}
                <Pressable
                  disabled={!hasDetails}
                  onPress={() => setExpandedDetailId((cur) => (cur === tool.id ? null : tool.id))}
                  style={styles.stepRow}
                >
                  <View style={styles.stepStatusIcon}>
                    {tool.status === 'running' ? (
                      <ActivityIndicator size="small" color={colors.accentWarm} style={styles.miniSpinner} />
                    ) : tool.status === 'awaiting_approval' ? (
                      <ShieldAlert size={12} color={colors.accentWarm} />
                    ) : tool.status === 'error' || tool.status === 'rejected' ? (
                      <CircleAlert size={12} color={colors.danger} />
                    ) : (
                      <Check size={12} color={colors.online} />
                    )}
                  </View>
                  <View style={styles.stepMain}>
                    <Text numberOfLines={1} style={styles.stepLabel}>
                      {desc.label}
                      {desc.detail ? <Text style={styles.stepDetail}> · {desc.detail}</Text> : null}
                    </Text>
                  </View>
                  {risk ? (
                    <View style={[styles.riskBadge, { backgroundColor: risk.bg }]}>
                      <Text style={[styles.riskText, { color: risk.fg }]}>{tool.riskTier}</Text>
                    </View>
                  ) : null}
                  {tool.durationMs !== undefined ? (
                    <Text style={styles.stepMs}>{formatDuration(tool.durationMs)}</Text>
                  ) : null}
                </Pressable>

                {detailOpen && hasDetails ? (
                  <View style={styles.detailBox}>
                    {Object.keys(tool.args ?? {}).length > 0 ? (
                      <Text selectable style={styles.detailCode}>
                        {JSON.stringify(tool.args, null, 2).slice(0, 600)}
                      </Text>
                    ) : null}
                    {tool.result ? (
                      <Text selectable style={styles.detailCode}>
                        {tool.result.slice(0, 800)}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    marginBottom: 8,
    gap: 6,
  },
  summaryPill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(28, 25, 23, 0.045)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  summaryLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  miniSpinner: {
    transform: [{ scale: 0.65 }],
    width: 14,
    height: 14,
  },
  summaryText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
    fontWeight: '500',
    flexShrink: 1,
  },
  durationText: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  timeline: {
    gap: 6,
    paddingLeft: 8,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle,
  },
  stepCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 5,
  },
  thoughtText: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.inkMuted,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepStatusIcon: {
    width: 16,
    alignItems: 'center',
  },
  stepMain: {
    flex: 1,
  },
  stepLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  stepDetail: {
    fontWeight: '400',
    color: colors.inkMuted,
  },
  riskBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  riskText: {
    fontSize: 10,
    fontWeight: '600',
  },
  stepMs: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  detailBox: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 8,
    padding: 8,
    gap: 6,
    marginTop: 2,
  },
  detailCode: {
    fontFamily: 'monospace',
    fontSize: 11,
    lineHeight: 16,
    color: colors.inkSecondary,
  },
});
