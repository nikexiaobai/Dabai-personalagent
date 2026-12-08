import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CheckCircle2, RotateCcw, Sparkles, X } from 'lucide-react-native';
import type { ModelConnectionTestResult, ModelSettingsView } from '@dabai/shared';
import {
  getModelSettings,
  resetModelSettings,
  testModelSettings,
  updateModelSettings,
} from '../api/client';
import { colors } from '../theme';

interface ModelSettingsModalProps {
  visible: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export function ModelSettingsModal({ visible, onClose, onSaved }: ModelSettingsModalProps) {
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<ModelSettingsView | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [toolModel, setToolModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ModelConnectionTestResult | null>(null);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    setTestResult(null);
    void getModelSettings()
      .then((s) => {
        setView(s);
        setBaseUrl(s.baseUrl);
        setModel(s.model);
        setToolModel(s.toolModel);
        setApiKey('');
      })
      .catch((e) => {
        Alert.alert('读取失败', e instanceof Error ? e.message : '无法读取模型配置');
      })
      .finally(() => setLoading(false));
  }, [visible]);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testModelSettings({
        baseUrl: baseUrl.trim() || undefined,
        model: model.trim() || undefined,
        toolModel: toolModel.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        model: model.trim(),
        baseUrl: baseUrl.trim(),
        latencyMs: 0,
        error: err instanceof Error ? err.message : '连接测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const next = await updateModelSettings({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        toolModel: toolModel.trim() || model.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      setView(next);
      setApiKey('');
      onSaved?.();
      onClose();
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '无法保存模型配置');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    Alert.alert('恢复默认配置', '确定清空自定义模型并回退到服务端 .env 配置吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '恢复默认',
        style: 'destructive',
        onPress: async () => {
          setSaving(true);
          try {
            const next = await resetModelSettings();
            setView(next);
            setBaseUrl(next.baseUrl);
            setModel(next.model);
            setToolModel(next.toolModel);
            setApiKey('');
            setTestResult(null);
            onSaved?.();
          } catch (e) {
            Alert.alert('重置失败', e instanceof Error ? e.message : '操作失败');
          } finally {
            setSaving(false);
          }
        },
      },
    ]);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <SafeAreaView style={styles.sheet} edges={['top', 'bottom']}>
          <View style={styles.head}>
            <View>
              <Text style={styles.title}>模型热配置</Text>
              <Text style={styles.sub}>
                {view?.source === 'custom' ? '当前生效：自定义热配置' : '当前生效：服务端 .env 默认'}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={20} color={colors.inkSecondary} />
            </Pressable>
          </View>

          {loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={colors.inkMuted} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              <View style={styles.field}>
                <Text style={styles.label}>API 地址（OpenAI 兼容 Base URL）</Text>
                <TextInput
                  value={baseUrl}
                  onChangeText={setBaseUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="https://api.openai.com/v1"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>主对话模型</Text>
                <TextInput
                  value={model}
                  onChangeText={setModel}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="例如：deepseek-v4.1-flash / gpt-4o"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>工具调度模型（留空同主模型）</Text>
                <TextInput
                  value={toolModel}
                  onChangeText={setToolModel}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="默认与主对话模型一致"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>
                  API Key（已保存：{view?.hasApiKey ? view.apiKeyMasked : '未配置'}）
                </Text>
                <TextInput
                  value={apiKey}
                  onChangeText={setApiKey}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="留空表示继续沿用当前密钥"
                  placeholderTextColor={colors.inkFaint}
                  style={styles.input}
                />
              </View>

              <View style={styles.helperActions}>
                <Pressable disabled={testing} onPress={() => void handleTest()} style={styles.testBtn}>
                  <Sparkles size={13} color={colors.inkPrimary} />
                  <Text style={styles.testBtnText}>{testing ? '测试连通中...' : '测试模型连接'}</Text>
                </Pressable>
                {view?.source === 'custom' ? (
                  <Pressable disabled={saving} onPress={handleReset} style={styles.resetBtn}>
                    <RotateCcw size={13} color={colors.inkSecondary} />
                    <Text style={styles.resetText}>恢复默认</Text>
                  </Pressable>
                ) : null}
              </View>

              {testResult ? (
                <View style={[styles.resultBox, !testResult.ok && styles.resultErr]}>
                  <View style={styles.resultHead}>
                    <CheckCircle2
                      size={14}
                      color={testResult.ok ? colors.online : colors.danger}
                    />
                    <Text
                      style={[
                        styles.resultTitle,
                        { color: testResult.ok ? colors.online : colors.danger },
                      ]}
                    >
                      {testResult.ok
                        ? `连通正常（${testResult.latencyMs}ms）`
                        : '连接测试失败'}
                    </Text>
                  </View>
                  <Text style={styles.resultDesc}>
                    {testResult.ok
                      ? `模型返回：${testResult.reply || 'OK'}`
                      : testResult.error || '请检查地址、模型名与密钥'}
                  </Text>
                </View>
              ) : null}
            </ScrollView>
          )}

          <View style={styles.footer}>
            <Pressable onPress={onClose} style={styles.cancelBtn}>
              <Text style={styles.cancelText}>取消</Text>
            </Pressable>
            <Pressable
              disabled={saving || !baseUrl.trim() || !model.trim()}
              onPress={() => void handleSave()}
              style={[
                styles.saveBtn,
                (saving || !baseUrl.trim() || !model.trim()) && { opacity: 0.45 },
              ]}
            >
              <Text style={styles.saveText}>{saving ? '保存中...' : '保存并立即生效'}</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(28, 25, 23, 0.36)',
  },
  sheet: {
    flex: 1,
    marginTop: 54,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  sub: {
    fontSize: 11.5,
    color: colors.inkMuted,
    marginTop: 2,
  },
  loadingBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    padding: 16,
    gap: 13,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.inkPrimary,
  },
  helperActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  testBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  testBtnText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkPrimary,
  },
  resetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.hover,
  },
  resetText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  resultBox: {
    backgroundColor: colors.onlineSoft,
    borderRadius: 12,
    padding: 11,
    gap: 4,
  },
  resultErr: {
    backgroundColor: colors.dangerBg,
  },
  resultHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  resultTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  resultDesc: {
    fontSize: 12,
    color: colors.inkSecondary,
    lineHeight: 18,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderDefault,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 14,
    color: colors.inkSecondary,
  },
  saveBtn: {
    flex: 1.5,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.inkPrimary,
    alignItems: 'center',
  },
  saveText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.white,
  },
});
