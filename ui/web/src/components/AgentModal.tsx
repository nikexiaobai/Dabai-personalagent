import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Bell, ImagePlus, Play, Trash2, X } from 'lucide-react';
import {
  AGENT_AVATAR_PRESETS,
  DABAI_BUILTIN_AVATARS,
  DEFAULT_AGENT_AVATAR,
  isCustomAvatarImage,
  normalizeAgentAvatar,
  type AgentProfile,
  type NotificationChannelId,
  type NotificationChannelInfo,
  type ScheduleRepeat,
  type SystemToolInfo,
  type UpsertAgentRequest,
} from '@dabai/shared';
import { getSystemHealth, listChannels } from '../api/chat';
import { compressAvatarImage } from '../utils/avatar';
import { AgentAvatar } from './AgentAvatar';
import './AgentModal.scss';

const FALLBACK_TOOLS: Array<{ name: string; title: string }> = [
  { name: 'get_current_time', title: '当前时间' },
  { name: 'memory_search', title: '搜索记忆' },
  { name: 'memory_read', title: '读取记忆' },
  { name: 'memory_write', title: '写入记忆' },
  { name: 'list_workspace_files', title: '查看目录' },
  { name: 'read_workspace_file', title: '读取文件' },
  { name: 'write_workspace_file', title: '写入文件（需审批）' },
  { name: 'sandbox_exec', title: '云沙箱代码' },
  { name: 'web_search', title: '联网搜索' },
  { name: 'web_fetch', title: '抓取网页' },
];

const TEMPLATES: Array<{ label: string; data: UpsertAgentRequest }> = [
  {
    label: '早间闹钟助手',
    data: {
      name: '早间闹钟助手',
      tagline: '每天 9 点叫醒并推送今日行动清单',
      avatar: 'assistant-amber',
      systemPrompt:
        '你是用户的早间闹钟助手。每次触发先获取当前日期星期并检索用户近期待办记忆，用简短温暖、有行动力的 100 字以内内容提醒今天最值得先做的 3 件事。',
      allowedTools: ['get_current_time', 'memory_search', 'memory_read'],
      schedule: {
        enabled: true,
        repeat: 'daily',
        time: '09:00',
        prompt: '早安！请查看当前时间和我的近期记忆待办，发给我一条简洁的早间叫醒提醒和今日优先事项。',
      },
    },
  },
  {
    label: '晚间复盘助手',
    data: {
      name: '晚间复盘助手',
      tagline: '每晚 21:30 带你做 3 分钟轻量复盘',
      avatar: 'assistant-lavender',
      systemPrompt:
        '你是用户的晚间复盘伙伴。主动发消息时，用温和克制的语气提出 3 个简短问题，帮用户快速回顾今天最有成就感的事、遇到的卡点和明天最重要的一件事。',
      allowedTools: ['get_current_time', 'memory_search', 'memory_read'],
      schedule: {
        enabled: true,
        repeat: 'daily',
        time: '21:30',
        prompt: '晚上好，请发起今天的 3 分钟晚间复盘对话。',
      },
    },
  },
  {
    label: '沙箱代码助手',
    data: {
      name: '沙箱代码助手',
      tagline: '专注写脚本并在隔离云沙箱里直接验证',
      avatar: 'assistant-sky',
      systemPrompt:
        '你是专注代码验证的工程师分身。拿到需求后直接写最简代码并通过 sandbox_exec 在云沙箱里实测运行，再给出验证后的结果和结论。',
      allowedTools: ['sandbox_exec', 'list_workspace_files', 'read_workspace_file'],
      schedule: null,
    },
  },
];

interface AgentModalProps {
  open: boolean;
  editing: AgentProfile | null;
  onClose: () => void;
  onSave: (data: UpsertAgentRequest, editingId?: string) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onTrigger?: (id: string) => Promise<void>;
}

export function AgentModal({
  open,
  editing,
  onClose,
  onSave,
  onDelete,
  onTrigger,
}: AgentModalProps) {
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [avatar, setAvatar] = useState<string>(DEFAULT_AGENT_AVATAR);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [allowedTools, setAllowedTools] = useState<string[]>(['get_current_time', 'memory_search', 'memory_read']);
  const [toolOptions, setToolOptions] = useState<Array<{ name: string; title: string; description?: string }>>(FALLBACK_TOOLS);
  const [notifyChannels, setNotifyChannels] = useState<NotificationChannelId[]>([]);
  const [channelOptions, setChannelOptions] = useState<NotificationChannelInfo[]>([]);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [repeat, setRepeat] = useState<ScheduleRepeat>('daily');
  const [time, setTime] = useState('09:00');
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [schedulePrompt, setSchedulePrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setModalError(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    void listChannels()
      .then(setChannelOptions)
      .catch(() => {});
    void getSystemHealth()
      .then((health) => {
        if (health.tools?.length) {
          setToolOptions(
            health.tools.map((t: SystemToolInfo) => ({
              name: t.name,
              title: t.title || t.name,
              description: t.description,
            })),
          );
        }
      })
      .catch(() => {});
    if (editing) {
      setName(editing.name);
      setTagline(editing.tagline);
      setAvatar(normalizeAgentAvatar(editing.avatar));
      setSystemPrompt(editing.systemPrompt);
      setAllowedTools(editing.allowedTools);
      setNotifyChannels(editing.notifyChannels ?? []);
      setScheduleEnabled(Boolean(editing.schedule?.enabled));
      setRepeat(editing.schedule?.repeat ?? 'daily');
      setTime(editing.schedule?.time ?? '09:00');
      setIntervalMinutes(editing.schedule?.intervalMinutes ?? 30);
      setSchedulePrompt(editing.schedule?.prompt ?? '');
    } else {
      applyTemplate(TEMPLATES[0].data);
    }
  }, [open, editing]);

  const applyTemplate = (tpl: UpsertAgentRequest) => {
    setName(tpl.name);
    setTagline(tpl.tagline ?? '');
    setAvatar(normalizeAgentAvatar(tpl.avatar));
    setSystemPrompt(tpl.systemPrompt);
    setAllowedTools(tpl.allowedTools ?? []);
    setNotifyChannels(tpl.notifyChannels ?? []);
    setScheduleEnabled(Boolean(tpl.schedule?.enabled));
    setRepeat(tpl.schedule?.repeat ?? 'daily');
    setTime(tpl.schedule?.time ?? '09:00');
    setIntervalMinutes(tpl.schedule?.intervalMinutes ?? 30);
    setSchedulePrompt(tpl.schedule?.prompt ?? '');
  };

  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setModalError(null);
      const dataUrl = await compressAvatarImage(file);
      setAvatar(dataUrl);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '头像图片处理失败，请更换图片重试');
    }
  };

  if (!open) return null;

  const toggleTool = (id: string) => {
    setAllowedTools((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
  };

  const toggleChannel = (id: NotificationChannelId) => {
    setNotifyChannels((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  };

  const requestDesktopNotify = () => {
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  };

  const handleSubmit = async () => {
    if (!name.trim() || !systemPrompt.trim() || saving) return;
    setSaving(true);
    setModalError(null);
    try {
      if (scheduleEnabled) requestDesktopNotify();
      await onSave(
        {
          name: name.trim(),
          tagline: tagline.trim(),
          avatar,
          systemPrompt: systemPrompt.trim(),
          allowedTools,
          notifyChannels,
          schedule: scheduleEnabled
            ? {
                enabled: true,
                repeat,
                time,
                intervalMinutes: repeat === 'interval' ? Math.max(1, Number(intervalMinutes) || 30) : undefined,
                prompt: schedulePrompt.trim() || `请按照你的职责给我发送一条最新提醒。`,
              }
            : null,
        },
        editing?.id,
      );
      onClose();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '保存角色失败');
    } finally {
      setSaving(false);
    }
  };

  const notifyPermission = 'Notification' in window ? Notification.permission : 'unsupported';

  return (
    <div className="agent-modal-mask" onClick={onClose}>
      <div
        className="agent-modal"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? '配置专项助手' : '新建专项助手'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="agent-modal__head">
          <h2>{editing ? '配置专项助手' : '新建专项助手'}</h2>
          <button type="button" onClick={onClose} className="agent-modal__close" aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="agent-modal__body">
          {modalError && <div className="agent-modal__error">{modalError}</div>}
          {!editing && (
            <div className="agent-modal__templates">
              <span>快速模板：</span>
              {TEMPLATES.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => applyTemplate(t.data)}
                  className="agent-modal__tpl-btn"
                >
                  <AgentAvatar avatar={t.data.avatar} name={t.data.name} size="xs" />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          )}

          <div className="agent-modal__field">
            <label>助手头像</label>
            <div className="agent-modal__avatars">
              {DABAI_BUILTIN_AVATARS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  onClick={() => setAvatar(item.id)}
                  className={`agent-modal__avatar-btn${avatar === item.id ? ' is-active' : ''}`}
                >
                  <AgentAvatar avatar={item.id} name={item.label} size="md" />
                </button>
              ))}

              {AGENT_AVATAR_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.label}
                  aria-label={preset.label}
                  onClick={() => setAvatar(preset.id)}
                  className={`agent-modal__avatar-btn${avatar === preset.id ? ' is-active' : ''}`}
                >
                  <AgentAvatar avatar={preset.id} name={preset.label} size="md" />
                </button>
              ))}

              {isCustomAvatarImage(avatar) && (
                <button
                  type="button"
                  title="当前自定义头像"
                  onClick={() => fileInputRef.current?.click()}
                  className="agent-modal__avatar-btn is-active"
                >
                  <AgentAvatar avatar={avatar} name={name || '自定义头像'} size="md" />
                </button>
              )}

              <button
                type="button"
                title="上传自定义头像"
                onClick={() => fileInputRef.current?.click()}
                className="agent-modal__upload-btn"
              >
                <ImagePlus size={15} />
                <span>上传</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleAvatarUpload(e)}
                hidden
              />
            </div>
          </div>

          <div className="agent-modal__row">
            <div className="agent-modal__field">
              <label>角色名称</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：早间闹钟助手"
              />
            </div>
            <div className="agent-modal__field">
              <label>一句话定位</label>
              <input
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder="例如：每天 9 点提醒今日计划"
              />
            </div>
          </div>

          <div className="agent-modal__field">
            <label>专属角色指令（决定它专注做什么）</label>
            <textarea
              rows={3}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="告诉它扮演什么角色、语气和输出风格..."
            />
          </div>

          <div className="agent-modal__field">
            <label>允许使用的能力（不选则默认全部可用）</label>
            <div className="agent-modal__tools">
              {toolOptions.map((t) => {
                const active = allowedTools.includes(t.name);
                return (
                  <button
                    key={t.name}
                    type="button"
                    title={t.description || t.name}
                    onClick={() => toggleTool(t.name)}
                    className={`agent-modal__tool-pill${active ? ' is-active' : ''}`}
                  >
                    {t.title}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 定时主动发消息配置 */}
          <div className="agent-modal__schedule">
            <div className="agent-modal__schedule-head">
              <label className="agent-modal__switch-label">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => {
                    setScheduleEnabled(e.target.checked);
                    if (e.target.checked) requestDesktopNotify();
                  }}
                />
                <span>开启定时主动发消息</span>
              </label>
              {scheduleEnabled && notifyPermission === 'default' && (
                <button type="button" onClick={requestDesktopNotify} className="agent-modal__notify-btn">
                  <Bell size={12} /> 开启桌面通知
                </button>
              )}
            </div>

            {scheduleEnabled && (
              <div className="agent-modal__schedule-body">
                <div className="agent-modal__row">
                  <div className="agent-modal__field">
                    <label>触发频率</label>
                    <select value={repeat} onChange={(e) => setRepeat(e.target.value as ScheduleRepeat)}>
                      <option value="daily">每天</option>
                      <option value="weekdays">仅工作日（周一至周五）</option>
                      <option value="interval">每隔 N 分钟（适合测试）</option>
                    </select>
                  </div>
                  <div className="agent-modal__field">
                    <label>{repeat === 'interval' ? '间隔（分钟）' : '提醒时间'}</label>
                    {repeat === 'interval' ? (
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={intervalMinutes}
                        onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                      />
                    ) : (
                      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                    )}
                  </div>
                </div>

                <div className="agent-modal__field">
                  <label>到点时给它下达的触发指令</label>
                  <textarea
                    rows={2}
                    value={schedulePrompt}
                    onChange={(e) => setSchedulePrompt(e.target.value)}
                    placeholder="例如：检查今天日期和我的待办记忆，给我发一条早安行动提醒。"
                  />
                </div>
              </div>
            )}
          </div>

          {channelOptions.length > 0 && (
            <div className="agent-modal__field">
              <label>同步外推到外部通知通道（关掉浏览器也能触达）</label>
              <div className="agent-modal__tools">
                {channelOptions.map((ch) => {
                  const active = notifyChannels.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      title={ch.hint}
                      onClick={() => toggleChannel(ch.id)}
                      className={`agent-modal__tool-pill${active ? ' is-active' : ''}`}
                    >
                      {ch.name}
                      {ch.configured ? ' · 已配' : ' · 未配'}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="agent-modal__foot">
          <div className="agent-modal__foot-left">
            {editing && onDelete && (
              <button
                type="button"
                onClick={async () => {
                  if (!window.confirm(`确定删除专项助手「${editing.name}」及其历史对话吗？`)) return;
                  try {
                    setModalError(null);
                    await onDelete(editing.id);
                    onClose();
                  } catch (err) {
                    setModalError(err instanceof Error ? err.message : '删除失败');
                  }
                }}
                className="agent-modal__btn agent-modal__btn--danger"
              >
                <Trash2 size={14} /> 删除
              </button>
            )}
            {editing && onTrigger && (
              <button
                type="button"
                onClick={async () => {
                  await onTrigger(editing.id);
                  onClose();
                }}
                className="agent-modal__btn agent-modal__btn--ghost"
              >
                <Play size={13} /> 立即试跑
              </button>
            )}
          </div>
          <div className="agent-modal__foot-right">
            <button type="button" onClick={onClose} className="agent-modal__btn agent-modal__btn--ghost">
              取消
            </button>
            <button
              type="button"
              disabled={!name.trim() || !systemPrompt.trim() || saving}
              onClick={() => void handleSubmit()}
              className="agent-modal__btn agent-modal__btn--primary"
            >
              {saving ? '保存中...' : editing ? '保存修改' : '创建角色'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
