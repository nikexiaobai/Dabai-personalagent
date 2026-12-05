import { useEffect, useState } from 'react';
import {
  Check,
  CircleAlert,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import type { ModelConnectionTestResult, ModelSettingsView } from '@dabai/shared';
import {
  getModelSettings,
  resetModelSettings,
  testModelSettings,
  updateModelSettings,
} from '../api/chat';
import './ModelSettingsModal.scss';

interface ModelSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: ModelSettingsView) => void;
}

const PROVIDER_PRESETS = [
  {
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    toolModel: 'deepseek-flash',
  },
  {
    name: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2.5',
    toolModel: 'kimi-k2.5',
  },
  {
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    toolModel: 'gpt-4o-mini',
  },
  {
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4',
    toolModel: 'google/gemini-2.5-flash',
  },
  {
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    toolModel: 'qwen2.5:7b',
  },
];

export function ModelSettingsModal({ open, onClose, onSaved }: ModelSettingsModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [current, setCurrent] = useState<ModelSettingsView | null>(null);
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [toolModel, setToolModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ModelConnectionTestResult | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    setTestResult(null);
    setSavedNotice(null);
    setApiKey('');
    setShowKey(false);

    getModelSettings()
      .then((s) => {
        if (!active) return;
        setCurrent(s);
        setModel(s.model);
        setBaseUrl(s.baseUrl);
        setToolModel(s.toolModel === s.model ? '' : s.toolModel);
      })
      .catch((e) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : '读取当前模型配置失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    setBaseUrl(preset.baseUrl);
    setModel(preset.model);
    setToolModel(preset.toolModel === preset.model ? '' : preset.toolModel);
    setTestResult(null);
    setError(null);
    setSavedNotice(null);
  };

  const buildPayload = () => ({
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    toolModel: toolModel.trim(),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
  });

  const handleTest = async () => {
    if (!model.trim() || !baseUrl.trim()) {
      setError('请先填写主对话模型与 API 地址');
      return;
    }
    setTesting(true);
    setError(null);
    setTestResult(null);
    setSavedNotice(null);
    try {
      const res = await testModelSettings(buildPayload());
      setTestResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接测试失败');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!model.trim()) {
      setError('请填写主对话模型名称');
      return;
    }
    if (!baseUrl.trim()) {
      setError('请填写兼容 OpenAI 协议的 API 地址');
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const updated = await updateModelSettings(buildPayload());
      setCurrent(updated);
      setApiKey('');
      setToolModel(updated.toolModel === updated.model ? '' : updated.toolModel);
      setSavedNotice(`已保存并热生效，当前模型：${updated.model}`);
      onSaved?.(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存模型配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setError(null);
    setTestResult(null);
    setSavedNotice(null);
    try {
      const restored = await resetModelSettings();
      setCurrent(restored);
      setModel(restored.model);
      setBaseUrl(restored.baseUrl);
      setToolModel(restored.toolModel === restored.model ? '' : restored.toolModel);
      setApiKey('');
      setSavedNotice(`已恢复 brain/.env 默认配置（${restored.model}）`);
      onSaved?.(restored);
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复默认配置失败');
    } finally {
      setResetting(false);
    }
  };

  const busy = loading || saving || testing || resetting;

  return (
    <div className="settings-modal-mask" onClick={onClose}>
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-settings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="settings-modal__head">
          <div className="settings-modal__head-left">
            <h2 id="model-settings-title">模型与接口设置</h2>
            {current && (
              <span
                className={`settings-modal__source${current.source === 'custom' ? ' settings-modal__source--custom' : ''}`}
              >
                {current.source === 'custom' ? '自定义配置生效中' : '.env 默认配置'}
              </span>
            )}
          </div>
          <button type="button" onClick={onClose} className="settings-modal__close" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="settings-modal__body">
          {loading ? (
            <div className="settings-modal__loading">
              <Loader2 size={16} className="settings-modal__spin" />
              <span>正在读取当前配置...</span>
            </div>
          ) : (
            <>
              <div className="settings-modal__presets">
                <span className="settings-modal__presets-label">
                  <Sparkles size={12} /> 快捷填充：
                </span>
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="settings-modal__preset-btn"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>

              <label className="settings-modal__field">
                <span>主对话模型 *</span>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    setSavedNotice(null);
                  }}
                  placeholder="例如：deepseek-v4.1-flash、kimi-k2.5、gpt-4o"
                />
                <small>可自由填写任何 OpenAI 兼容接口支持的模型 ID，保存后立即生效。</small>
              </label>

              <label className="settings-modal__field">
                <span>API 地址（Base URL）*</span>
                <input
                  type="url"
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setSavedNotice(null);
                  }}
                  placeholder="https://api.deepseek.com/v1"
                />
                <small>请求时会自动拼接 <code>/chat/completions</code>，支持官方接口、中转站或本地 Ollama。</small>
              </label>

              <label className="settings-modal__field">
                <span>API Key</span>
                <div className="settings-modal__secret-wrap">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setSavedNotice(null);
                    }}
                    placeholder={
                      current?.hasApiKey
                        ? `已保存（${current.apiKeyMasked}），留空则沿用原密钥`
                        : '输入你的 API Key（仅保存在本机 brain/vault）'
                    }
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="settings-modal__eye"
                    title={showKey ? '隐藏密钥' : '显示密钥'}
                    aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                  >
                    {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <small className="settings-modal__vault-note">
                  <ShieldCheck size={12} /> 密钥仅落盘在本机 <code>brain/vault/llm.settings.json</code>（已被 Git 忽略，绝不透传给沙箱）。
                </small>
              </label>

              <label className="settings-modal__field">
                <span>工具调度模型（选填）</span>
                <input
                  type="text"
                  value={toolModel}
                  onChange={(e) => {
                    setToolModel(e.target.value);
                    setSavedNotice(null);
                  }}
                  placeholder={`留空则与主对话模型相同（${model.trim() || '同上'}）`}
                />
                <small>用于后台自动起标题、记忆提炼与历史对话压缩，可指定更快的轻量模型。</small>
              </label>

              {testResult && (
                <div
                  className={`settings-modal__banner ${
                    testResult.ok ? 'settings-modal__banner--ok' : 'settings-modal__banner--err'
                  }`}
                >
                  {testResult.ok ? <Check size={14} /> : <CircleAlert size={14} />}
                  <span>
                    {testResult.ok
                      ? `连接成功（${testResult.latencyMs}ms）· 模型 ${testResult.model} 响应正常`
                      : testResult.error || '模型连接失败'}
                  </span>
                </div>
              )}

              {savedNotice && (
                <div className="settings-modal__banner settings-modal__banner--ok">
                  <Check size={14} />
                  <span>{savedNotice}</span>
                </div>
              )}

              {error && (
                <div className="settings-modal__banner settings-modal__banner--err">
                  <CircleAlert size={14} />
                  <span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="settings-modal__foot">
          <div>
            {current?.source === 'custom' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReset()}
                className="settings-modal__btn settings-modal__btn--subtle"
              >
                <RotateCcw size={13} />
                <span>{resetting ? '恢复中...' : '恢复 .env 默认'}</span>
              </button>
            )}
          </div>

          <div className="settings-modal__foot-right">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTest()}
              className="settings-modal__btn"
            >
              {testing ? <Loader2 size={13} className="settings-modal__spin" /> : <Wifi size={13} />}
              <span>{testing ? '测试中...' : '测试连接'}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave()}
              className="settings-modal__btn settings-modal__btn--primary"
            >
              {saving ? '保存中...' : '保存并生效'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
