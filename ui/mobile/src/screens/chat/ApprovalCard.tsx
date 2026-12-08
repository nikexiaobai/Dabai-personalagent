import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check, ShieldAlert, X } from 'lucide-react-native';
import type { ApprovalRequest } from '@dabai/shared';
import { colors } from '../../theme';
import { styles } from './styles';

/** L3 高危操作审批卡片 */
export function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: ApprovalRequest;
  onResolve: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  const act = async (decision: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(decision);
    try {
      await onResolve(approval.id, decision);
    } finally {
      setBusy(null);
    }
  };

  const previewText =
    approval.toolName === 'write_workspace_file' && typeof approval.args.content === 'string'
      ? `路径：${String(approval.args.path ?? '')}\n\n${approval.args.content.slice(0, 500)}${approval.args.content.length > 500 ? '\n…' : ''}`
      : JSON.stringify(approval.args, null, 2);

  return (
    <View style={styles.approvalCard}>
      <View style={styles.approvalHead}>
        <View style={styles.approvalTitleRow}>
          <ShieldAlert size={15} color="#b45309" />
          <Text style={styles.approvalTitle}>需要确认高危操作（{approval.riskTier}）</Text>
        </View>
        <Text style={styles.approvalHash}>#{approval.argsHash.slice(0, 8)}</Text>
      </View>
      <Text style={styles.approvalSummary}>
        {approval.summary}
        {approval.summary.includes(approval.toolName) ? '' : ` · ${approval.toolName}`}
      </Text>
      <View style={styles.approvalArgsBox}>
        <Text selectable style={styles.approvalArgsText}>
          {previewText}
        </Text>
      </View>
      <View style={styles.approvalActions}>
        <Pressable
          disabled={busy !== null}
          onPress={() => void act('reject')}
          style={[styles.approvalRejectBtn, busy !== null && styles.btnDisabled]}
        >
          <X size={13} color={colors.inkSecondary} />
          <Text style={styles.approvalRejectText}>{busy === 'reject' ? '处理中...' : '拒绝'}</Text>
        </Pressable>
        <Pressable
          disabled={busy !== null}
          onPress={() => void act('approve')}
          style={[styles.approvalApproveBtn, busy !== null && styles.btnDisabled]}
        >
          <Check size={13} color={colors.white} />
          <Text style={styles.approvalApproveText}>{busy === 'approve' ? '执行中...' : '仅本次批准'}</Text>
        </Pressable>
      </View>
    </View>
  );
}
