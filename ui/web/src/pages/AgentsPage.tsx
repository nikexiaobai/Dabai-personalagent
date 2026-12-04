import { useState } from 'react';
import { Clock, MessageSquare, Play, Plus, Settings2 } from 'lucide-react';
import type { AgentProfile } from '@dabai/shared';
import { AssistantScene, type AssistantSceneState } from '../components/AssistantScene';
import './AgentsPage.scss';

interface AgentsPageProps {
  agents: AgentProfile[];
  runningAgentIds?: Set<string>;
  notice?: string | null;
  error?: string | null;
  onOpenNew: () => void;
  onEdit: (agent: AgentProfile) => void;
  onTrigger: (agent: AgentProfile) => void;
  onOpenChat: (agent: AgentProfile) => void;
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
  runningAgentIds,
  notice,
  error,
  onOpenNew,
  onEdit,
  onTrigger,
  onOpenChat,
}: AgentsPageProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  return (
    <main className="agents-page">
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
            const isRunning = Boolean(runningAgentIds?.has(agent.id));
            const sceneState: AssistantSceneState = isRunning
              ? 'typing'
              : hoveredId === agent.id
                ? 'typing'
                : agent.unreadCount > 0
                  ? 'celebrate'
                  : 'idle';
            return (
              <article
                key={agent.id}
                className="agents-page__card"
                onMouseEnter={() => setHoveredId(agent.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === agent.id ? null : cur))}
              >
                <div className="agents-page__card-head">
                  <div className="agents-page__identity">
                    <AssistantScene
                      avatar={agent.avatar}
                      name={agent.name}
                      size="sm"
                      state={sceneState}
                      interactive
                    />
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

                  {!agent.isDefault && (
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
