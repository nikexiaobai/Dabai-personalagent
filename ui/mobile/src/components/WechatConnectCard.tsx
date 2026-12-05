import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  LogOut,
  MessageCircle,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react-native';
import type { WechatBotStatus } from '@dabai/shared';
import {
  cancelWechatLogin,
  logoutWechat,
  reconnectWechat,
  startWechatLogin,
  submitWechatVerifyCode,
  testWechatPush,
} from '../api/client';
import { colors } from '../theme';

interface WechatConnectCardProps {
  status: WechatBotStatus | null;
  onStatusChange: (next: WechatBotStatus) => void;
  onOpenSession?: (sessionId: string) => void;
}

export function WechatConnectCard({
  status,
  onStatusChange,
  onOpenSession,
}: WechatConnectCardProps) {
  const [busy, setBusy] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (fn: () => Promise<WechatBotStatus>) => {
    setBusy(true);
    setNotice(null);
    try {
      const next = await fn();
      onStatusChange(next);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await testWechatPush();
      onStatusChange(res.status);
      setNotice(res.ok ? '已发送测试消息，请查收个人微信。' : '测试推送失败，请先在微信里发一句任意消息激活会话。');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '测试失败');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    Alert.alert('解绑个人微信', '确定退出登录并清除本地微信凭证吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '解绑',
        style: 'destructive',
        onPress: () => void run(logoutWechat),
      },
    ]);
  };

  const state = status?.state ?? 'disconnected';
  const connected = state === 'connected';
  const isQrFlow = state === 'qr_ready' || state === 'scanned' || state === 'need_verifycode';

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={styles.headLeft}>
          <View style={[styles.iconBox, connected && styles.iconBoxOnline]}>
            <MessageCircle size={17} color={connected ? colors.wechat : colors.inkSecondary} />
          </View>
          <View style={styles.headMeta}>
            <View style={styles.titleRow}>
              <Text style={styles.title}>个人微信 Bot</Text>
              <View style={[styles.badge, connected && styles.badgeOnline]}>
                <Text style={[styles.badgeText, connected && styles.badgeTextOnline]}>
                  {connected
                    ? '已连接'
                    : state === 'paused'
                      ? '需重连'
                      : isQrFlow
                        ? '登录中'
                        : '未绑定'}
                </Text>
              </View>
            </View>
            <Text style={styles.sub}>免穿透长轮询，支持文字/语音/图片与远程审批</Text>
          </View>
        </View>
      </View>

      {status?.message ? <Text style={styles.desc}>{status.message}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {isQrFlow && status?.qrDataUrl ? (
        <View style={styles.qrBox}>
          <Image source={{ uri: status.qrDataUrl }} style={styles.qrImage} resizeMode="contain" />
          <Text style={styles.qrHint}>
            {state === 'scanned'
              ? '已扫码，请在微信上点击确认连接'
              : '建议用另一台设备微信扫码，或在电脑网页端打开「工具」页扫码'}
          </Text>

          {state === 'need_verifycode' ? (
            <View style={styles.verifyWrap}>
              <Text style={styles.verifyPrompt}>
                {status.verifyCodePrompt || '请输入微信上显示的配对数字码'}
              </Text>
              <View style={styles.verifyRow}>
                <TextInput
                  value={verifyCode}
                  onChangeText={setVerifyCode}
                  keyboardType="number-pad"
                  placeholder="输入配对码"
                  style={styles.verifyInput}
                />
                <Pressable
                  disabled={busy || !verifyCode.trim()}
                  onPress={() =>
                    void run(async () => {
                      const next = await submitWechatVerifyCode(verifyCode.trim());
                      setVerifyCode('');
                      return next;
                    })
                  }
                  style={[styles.primaryBtn, (!verifyCode.trim() || busy) && styles.disabled]}
                >
                  <Text style={styles.primaryBtnText}>提交</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <Pressable
            disabled={busy}
            onPress={() => void run(cancelWechatLogin)}
            style={styles.ghostBtn}
          >
            <Text style={styles.ghostBtnText}>取消扫码</Text>
          </Pressable>
        </View>
      ) : null}

      {connected ? (
        <>
          <View style={styles.metrics}>
            <View style={styles.metricItem}>
              <Text style={styles.metricVal}>{status?.inboundCount ?? 0}</Text>
              <Text style={styles.metricLabel}>收到微信</Text>
            </View>
            <View style={styles.metricItem}>
              <Text style={styles.metricVal}>{status?.outboundCount ?? 0}</Text>
              <Text style={styles.metricLabel}>回复/推送</Text>
            </View>
            <View style={styles.metricItem}>
              <View style={styles.ownerRow}>
                <ShieldCheck size={12} color={colors.wechat} />
                <Text numberOfLines={1} style={styles.ownerVal}>
                  {status?.ownerUserIdMasked || '待激活'}
                </Text>
              </View>
              <Text style={styles.metricLabel}>主人白名单</Text>
            </View>
          </View>

          <View style={styles.actions}>
            {status?.sessionId && onOpenSession ? (
              <Pressable
                onPress={() => onOpenSession(status.sessionId!)}
                style={styles.primaryBtn}
              >
                <MessageCircle size={13} color={colors.white} />
                <Text style={styles.primaryBtnText}>打开微信对话</Text>
              </Pressable>
            ) : null}
            <Pressable disabled={busy} onPress={() => void handleTest()} style={styles.ghostBtn}>
              <Send size={12} color={colors.inkPrimary} />
              <Text style={styles.ghostBtnText}>测试推送</Text>
            </Pressable>
            <Pressable disabled={busy} onPress={handleLogout} style={styles.ghostBtn}>
              <LogOut size={12} color={colors.danger} />
              <Text style={[styles.ghostBtnText, { color: colors.danger }]}>解绑</Text>
            </Pressable>
          </View>
        </>
      ) : !isQrFlow ? (
        <View style={styles.actions}>
          {state === 'paused' ? (
            <Pressable
              disabled={busy}
              onPress={() => void run(reconnectWechat)}
              style={styles.primaryBtn}
            >
              <RefreshCw size={13} color={colors.white} />
              <Text style={styles.primaryBtnText}>尝试重连</Text>
            </Pressable>
          ) : null}
          <Pressable
            disabled={busy}
            onPress={() => void run(startWechatLogin)}
            style={[styles.primaryBtn, { backgroundColor: colors.wechat }]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={colors.white} style={{ transform: [{ scale: 0.7 }] }} />
            ) : (
              <QrCode size={13} color={colors.white} />
            )}
            <Text style={styles.primaryBtnText}>生成扫码二维码</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 15,
    padding: 14,
    gap: 10,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBoxOnline: {
    backgroundColor: colors.wechatSoft,
  },
  headMeta: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  title: {
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  badgeOnline: {
    backgroundColor: colors.wechatSoft,
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.inkSecondary,
  },
  badgeTextOnline: {
    color: colors.wechat,
  },
  sub: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  desc: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkSecondary,
  },
  notice: {
    fontSize: 12,
    color: colors.accentWarm,
    backgroundColor: colors.accentWarmSoft,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  qrBox: {
    alignItems: 'center',
    backgroundColor: colors.surfaceMuted,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  qrImage: {
    width: 196,
    height: 196,
    borderRadius: 10,
    backgroundColor: colors.white,
  },
  qrHint: {
    fontSize: 12,
    color: colors.inkSecondary,
    textAlign: 'center',
    lineHeight: 17,
  },
  verifyWrap: {
    width: '100%',
    gap: 6,
  },
  verifyPrompt: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkPrimary,
    textAlign: 'center',
  },
  verifyRow: {
    flexDirection: 'row',
    gap: 8,
  },
  verifyInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 14,
    color: colors.inkPrimary,
  },
  metrics: {
    flexDirection: 'row',
    gap: 8,
  },
  metricItem: {
    flex: 1,
    backgroundColor: colors.surfaceMuted,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 2,
  },
  metricVal: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.inkPrimary,
  },
  ownerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  ownerVal: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  metricLabel: {
    fontSize: 10.5,
    color: colors.inkMuted,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.inkPrimary,
  },
  primaryBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.white,
  },
  ghostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  ghostBtnText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  disabled: {
    opacity: 0.45,
  },
});
