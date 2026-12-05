import { useRef, useState, type ChangeEvent } from 'react';
import { Bell, Camera, Clock, MessageSquare, Play, Plus, RotateCcw, Settings2 } from 'lucide-react';
import { isCustomAvatarImage, type AgentProfile, type NotificationChannelId } from '@dabai/shared';
import { AgentAvatar } from '../components/AgentAvatar';
import { compressAvatarImage } from '../utils/avatar';
import './AgentsPage.scss';

const CHANNEL_NAME: Record<NotificationChannelId, string> = {
  wechat: '微信',
  feishu: '飞书',
  telegram: 'Telegram',
  ntfy: 'ntfy',
  webhook: 'Webhook',
};

interface AgentsPageProps {
  agents: AgentProfile[];
  notice?: string | null;
  error?: string | null;
  onOpenNew: () => void;
  onEdit: (agent: AgentProfile) => void;
  onTrigger: (agent: AgentProfile) => void;
  onOpenChat: (agent: AgentProfile) => void;
  onChangeDabaiAvatar?: (avatar: string) => Promise<void>;
}

function formatSchedule(agent: AgentProfile): string | null {
  const s = agent.schedule;
  if (!s?.enabled) return null;
  if (s.repeat === 'interval') return `每 ${s.intervalMinutes ?? 30} 分钟自动触发`;
  if (s.repeat === 'weekdays') return `工作日 ${s.time}`;
  return `每天 ${s.time}`;
}

export function AgentsPage({
  agents,
  notice,
  error,
  onOpenNew,
  onEdit,
  onTrigger,
  onOpenChat,
  onChangeDabaiAvatar,
}: AgentsPageProps) {
  const dabaiAvatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarSaving, setAvatarSaving] = useState(false);

  const handleDabaiAvatarFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onChangeDabaiAvatar) return;
    setAvatarSaving(true);
    try {
      const dataUrl = await compressAvatarImage(file);
      await onChangeDabaiAvatar(dataUrl);
    } catch {
      // 错误由上层统一展示
    } finally {
      setAvatarSaving(false);
    }
  };

  const handleResetDabaiAvatar = async () => {
    if (!onChangeDabaiAvatar || avatarSaving) return;
    setAvatarSaving(true);
    try {
      await onChangeDabaiAvatar('dabai');
    } catch {
      // 错误由上层统一展示
    } finally {
      setAvatarSaving(false);
    }
  };

  return (
    <main className="agents-page">
      <input
        ref={dabaiAvatarInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void handleDabaiAvatarFile(e)}
      />
      <div className="agents-page__inner">
        <div className="agents-page__head">
          <div>
            <h1>专项助手</h1>
            <p>按不同场景创建专注角色，支持限定工具范围与定时主动发消息。</p>
          </div>
          <button type="button" onClick={onOpenNew} className="agents-page__primary-btn">
            <Plus size={15} />
            <span>新建专项助手</span>
          </button>
        </div>

        {notice && <div className="agents-page__notice">{notice}</div>}
        {error && <div className="agents-page__error">{error}</div>}

        <div className="agents-page__grid">
          {agents.map((agent) => {
            const scheduleText = formatSchedule(agent);
            return (
              <article key={agent.id} className="agents-page__card">
                <div className="agents-page__card-head">
                  <div className="agents-page__identity">
                    <AgentAvatar avatar={agent.avatar} name={agent.name} size="lg" />
                    <div>
                      <div className="agents-page__name-row">
                        <h2>{agent.name}</h2>
                        {agent.isDefault && <span className="agents-page__badge">内置主力</span>}
                        {agent.unreadCount > 0 && (
                          <span className="agents-page__unread">{agent.unreadCount} 条未读</span>
                        )}
                      </div>
                      <p className="agents-page__tagline">{agent.tagline || '专属个人助手'}</p>
                    </div>
                  </div>
                </div>

                <p className="agents-page__prompt">{agent.systemPrompt}</p>

                <div className="agents-page__tags">
                  {scheduleText && (
                    <span className="agents-page__tag agents-page__tag--schedule">
                      <Clock size={12} />
                      {scheduleText}
                    </span>
                  )}
                  <span className="agents-page__tag">
                    {agent.allowedTools.length > 0
                      ? `${agent.allowedTools.length} 项限定工具`
                      : '全部工具可用'}
                  </span>
                  {agent.notifyChannels && agent.notifyChannels.length > 0 && (
                    <span className="agents-page__tag">
                      <Bell size={11} />
                      外推：{agent.notifyChannels.map((c) => CHANNEL_NAME[c] ?? c).join(' / ')}
                    </span>
                  )}
                </div>

                <div className="agents-page__foot">
                  <button
                    type="button"
                    onClick={() => onOpenChat(agent)}
                    className="agents-page__primary-btn agents-page__primary-btn--sm"
                  >
                    <MessageSquare size={13} />
                    <span>进入对话</span>
                  </button>

                  {agent.isDefault && onChangeDabaiAvatar ? (
                    <div className="agents-page__foot-right">
                      <button
                        type="button"
                        disabled={avatarSaving}
                        onClick={() => dabaiAvatarInputRef.current?.click()}
                        className="agents-page__ghost-btn"
                        title="上传本地图片替换大白头像"
                      >
                        <Camera size={13} />
                        <span>{avatarSaving ? '更新中...' : '换头像'}</span>
                      </button>
                      {isCustomAvatarImage(agent.avatar) && (
                        <button
                          type="button"
                          disabled={avatarSaving}
                          onClick={() => void handleResetDabaiAvatar()}
                          className="agents-page__ghost-btn"
                          title="恢复内置默认头像"
                        >
                          <RotateCcw size={13} />
                          <span>恢复默认</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    !agent.isDefault && (
                      <div className="agents-page__foot-right">
                        <button
                          type="button"
                          onClick={() => onTrigger(agent)}
                          className="agents-page__ghost-btn"
                          title="立即试跑一次"
                        >
                          <Play size={13} />
                          <span>试跑</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onEdit(agent)}
                          className="agents-page__ghost-btn"
                        >
                          <Settings2 size={13} />
                          <span>配置</span>
                        </button>
                      </div>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </main>
  );
}
