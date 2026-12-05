import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  CircleAlert,
  Cpu,
  Eye,
  EyeOff,
  ImagePlus,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserRound,
  Wifi,
  X,
} from 'lucide-react';
import {
  AGENT_AVATAR_PRESETS,
  type AgentProfile,
  type ModelConnectionTestResult,
  type ModelSettingsView,
  type UpsertAgentRequest,
} from '@dabai/shared';
import {
  getModelSettings,
  resetModelSettings,
  testModelSettings,
  updateModelSettings,
} from '../api/chat';
import { compressAvatarImage } from '../utils/avatar';
import { AgentAvatar } from './AgentAvatar';
import './ModelSettingsModal.scss';

export type SettingsTabKey = 'profile' | 'model';

interface ModelSettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabKey;
  dabaiAgent?: AgentProfile | null;
  onClose: () => void;
  onSaveProfile?: (payload: Partial<UpsertAgentRequest>) => Promise<void>;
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

export function ModelSettingsModal({
  open,
  initialTab = 'profile',
  dabaiAgent,
  onClose,
  onSaveProfile,
  onSaved,
}: ModelSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);

  // ==================== 个人助手资料表单 ====================
  const [profileName, setProfileName] = useState('');
  const [profileTagline, setProfileTagline] = useState('');
  const [profileAvatar, setProfileAvatar] = useState('dabai');
  const [profilePrompt, setProfilePrompt] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [avatarCompressing, setAvatarCompressing] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const hydratedProfileRef = useRef(false);

  // ==================== 模型与接口表单 ====================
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

  // 打开时同步初始标签页与个人助手资料（避免保存或 SSE 刷新时误清提示或覆盖输入）
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      hydratedProfileRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    if (justOpened) {
      wasOpenRef.current = true;
      setActiveTab(initialTab);
      setProfileNotice(null);
      setProfileError(null);
    }
    if (justOpened || (!hydratedProfileRef.current && dabaiAgent)) {
      setProfileName(dabaiAgent?.name || '大白');
      setProfileTagline(dabaiAgent?.tagline || '主力个人助手');
      setProfileAvatar(dabaiAgent?.avatar || 'dabai');
      setProfilePrompt(dabaiAgent?.systemPrompt || '');
      if (dabaiAgent) hydratedProfileRef.current = true;
    }
  }, [open, initialTab, dabaiAgent]);

  // 读取模型配置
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

  // ==================== 个人助手资料操作 ====================
  const handleAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarCompressing(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const dataUrl = await compressAvatarImage(file);
      setProfileAvatar(dataUrl);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setAvatarCompressing(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!onSaveProfile) return;
    const cleanName = profileName.trim();
    if (!cleanName) {
      setProfileError('请填写个人助手名称');
      return;
    }
    setProfileSaving(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      await onSaveProfile({
        name: cleanName,
        tagline: profileTagline.trim(),
        avatar: profileAvatar,
        systemPrompt: profilePrompt.trim() || dabaiAgent?.systemPrompt || '',
      });
      setProfileNotice('已保存个人助手资料，全站头像与名称已实时更新。');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : '保存助手资料失败');
    } finally {
      setProfileSaving(false);
    }
  };

  // ==================== 模型与接口操作 ====================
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

  const handleSaveModel = async () => {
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

  const handleResetModel = async () => {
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

  const modelBusy = loading || saving || testing || resetting;
  const profileBusy = profileSaving || avatarCompressing;

  return (
    <div className="settings-modal-mask" onClick={onClose}>
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="settings-modal__head">
          <div className="settings-modal__head-left">
            <h2 id="settings-modal-title">设置</h2>
            <div className="settings-modal__tabs" role="tablist" aria-label="设置分类">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'profile'}
                onClick={() => setActiveTab('profile')}
                className={`settings-modal__tab${activeTab === 'profile' ? ' is-active' : ''}`}
              >
                <UserRound size={13} />
                <span>个人助手资料</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'model'}
                onClick={() => setActiveTab('model')}
                className={`settings-modal__tab${activeTab === 'model' ? ' is-active' : ''}`}
              >
                <Cpu size={13} />
                <span>模型与接口</span>
              </button>
            </div>
          </div>
          <button type="button" onClick={onClose} className="settings-modal__close" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        {activeTab === 'profile' ? (
          <>
            <div className="settings-modal__body">
              <div className="settings-modal__profile-card">
                <div className="settings-modal__avatar-hero">
                  <AgentAvatar
                    avatar={profileAvatar}
                    name={profileName || '大白'}
                    size="xl"
                    className="settings-modal__avatar-preview"
                  />
                  <div className="settings-modal__avatar-meta">
                    <div className="settings-modal__avatar-name">{profileName.trim() || '大白'}</div>
                    <div className="settings-modal__avatar-tag">
                      {profileTagline.trim() || '主力个人助手'}
                    </div>
                    <div className="settings-modal__avatar-actions">
                      <button
                        type="button"
                        disabled={profileBusy}
                        onClick={() => avatarInputRef.current?.click()}
                        className="settings-modal__btn settings-modal__btn--sm"
                      >
                        {avatarCompressing ? (
                          <Loader2 size={13} className="settings-modal__spin" />
                        ) : (
                          <ImagePlus size={13} />
                        )}
                        <span>{avatarCompressing ? '处理中...' : '上传本地头像'}</span>
                      </button>
                      {profileAvatar !== 'dabai' && (
                        <button
                          type="button"
                          disabled={profileBusy}
                          onClick={() => {
                            setProfileAvatar('dabai');
                            setProfileNotice(null);
                          }}
                          className="settings-modal__btn settings-modal__btn--sm settings-modal__btn--subtle"
                        >
                          <RotateCcw size={12} />
                          <span>恢复默认大白</span>
                        </button>
                      )}
                      <input
                        ref={avatarInputRef}
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => void handleAvatarFileChange(e)}
                      />
                    </div>
                  </div>
                </div>

                <div className="settings-modal__avatar-presets">
                  <span className="settings-modal__avatar-presets-label">或选择内置形象：</span>
                  <div className="settings-modal__avatar-grid">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileAvatar('dabai');
                        setProfileNotice(null);
                      }}
                      className={`settings-modal__avatar-option${profileAvatar === 'dabai' ? ' is-active' : ''}`}
                      title="圣诞大白（默认）"
                    >
                      <AgentAvatar avatar="dabai" name="圣诞大白" size="sm" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProfileAvatar('dabai-classic');
                        setProfileNotice(null);
                      }}
                      className={`settings-modal__avatar-option${profileAvatar === 'dabai-classic' ? ' is-active' : ''}`}
                      title="经典大白（初版）"
                    >
                      <AgentAvatar avatar="dabai-classic" name="经典大白" size="sm" />
                    </button>
                    {AGENT_AVATAR_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setProfileAvatar(preset.id);
                          setProfileNotice(null);
                        }}
                        className={`settings-modal__avatar-option${profileAvatar === preset.id ? ' is-active' : ''}`}
                        title={preset.label}
                      >
                        <AgentAvatar avatar={preset.id} name={preset.label} size="sm" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="settings-modal__row2">
                <label className="settings-modal__field">
                  <span>助手昵称 *</span>
                  <input
                    type="text"
                    value={profileName}
                    maxLength={60}
                    onChange={(e) => {
                      setProfileName(e.target.value);
                      setProfileNotice(null);
                    }}
                    placeholder="例如：大白 / Dabai / Jarvis"
                  />
                </label>

                <label className="settings-modal__field">
                  <span>一句话简介</span>
                  <input
                    type="text"
                    value={profileTagline}
                    maxLength={160}
                    onChange={(e) => {
                      setProfileTagline(e.target.value);
                      setProfileNotice(null);
                    }}
                    placeholder="例如：个人助手 / 全能生活与工作搭档"
                  />
                </label>
              </div>

              <label className="settings-modal__field">
                <span>性格与沟通偏好（系统提示词）</span>
                <textarea
                  rows={4}
                  value={profilePrompt}
                  maxLength={12000}
                  onChange={(e) => {
                    setProfilePrompt(e.target.value);
                    setProfileNotice(null);
                  }}
                  placeholder="描述你希望个人助手的说话语气、回答风格与默认原则..."
                />
                <small>修改后对网页端、移动端与个人微信 Bot 的新回复同步生效。</small>
              </label>

              {profileNotice && (
                <div className="settings-modal__banner settings-modal__banner--ok">
                  <Check size={14} />
                  <span>{profileNotice}</span>
                </div>
              )}

              {profileError && (
                <div className="settings-modal__banner settings-modal__banner--err">
                  <CircleAlert size={14} />
                  <span>{profileError}</span>
                </div>
              )}
            </div>

            <div className="settings-modal__foot">
              <div />
              <div className="settings-modal__foot-right">
                <button type="button" onClick={onClose} className="settings-modal__btn">
                  关闭
                </button>
                <button
                  type="button"
                  disabled={profileBusy || !profileName.trim()}
                  onClick={() => void handleSaveProfile()}
                  className="settings-modal__btn settings-modal__btn--primary"
                >
                  {profileSaving ? '保存中...' : '保存资料'}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="settings-modal__body">
              {loading ? (
                <div className="settings-modal__loading">
                  <Loader2 size={16} className="settings-modal__spin" />
                  <span>正在读取当前配置...</span>
                </div>
              ) : (
                <>
                  <div className="settings-modal__model-top">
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
                    {current && (
                      <span
                        className={`settings-modal__source${current.source === 'custom' ? ' settings-modal__source--custom' : ''}`}
                      >
                        {current.source === 'custom' ? '自定义配置生效中' : '.env 默认配置'}
                      </span>
                    )}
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
                    <small>
                      请求时会自动拼接 <code>/chat/completions</code>，支持官方接口、中转站或本地 Ollama。
                    </small>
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
                      <ShieldCheck size={12} /> 密钥仅落盘在本机 <code>brain/vault/llm.settings.json</code>
                      （已被 Git 忽略，绝不透传给沙箱）。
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
                    disabled={modelBusy}
                    onClick={() => void handleResetModel()}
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
                  disabled={modelBusy}
                  onClick={() => void handleTest()}
                  className="settings-modal__btn"
                >
                  {testing ? <Loader2 size={13} className="settings-modal__spin" /> : <Wifi size={13} />}
                  <span>{testing ? '测试中...' : '测试连接'}</span>
                </button>
                <button
                  type="button"
                  disabled={modelBusy}
                  onClick={() => void handleSaveModel()}
                  className="settings-modal__btn settings-modal__btn--primary"
                >
                  {saving ? '保存中...' : '保存并生效'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
