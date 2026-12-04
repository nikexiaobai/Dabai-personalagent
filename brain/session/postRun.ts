import type { AgentProfile, GlobalEvent } from '@dabai/shared';
import { dispatchNotifications } from '../channels/dispatcher.ts';
import { generateSmartTitle, reflectAfterTurn } from '../memory/reflect.ts';
import { sessionStore } from '../storage/sessionStore.ts';
import { compactSessionIfNeeded } from './context.ts';

export function notifyScheduledFinish(params: {
  sessionId: string;
  agent: AgentProfile | null;
  lastAssistantText: string;
  hasActiveViewer: boolean;
  emitGlobal: (event: GlobalEvent) => void;
}): void {
  const { sessionId, agent, lastAssistantText, hasActiveViewer, emitGlobal } = params;
  if (!agent || agent.isDefault || !lastAssistantText) return;

  if (!hasActiveViewer) {
    sessionStore.incrementAgentUnread(agent.id);
  }
  const createdAt = new Date().toISOString();
  emitGlobal({
    type: 'agent_notification',
    agentId: agent.id,
    agentName: agent.name,
    avatar: agent.avatar,
    sessionId,
    preview: lastAssistantText.replace(/\s+/g, ' ').slice(0, 90),
    createdAt,
  });

  if (agent.notifyChannels?.length) {
    void dispatchNotifications(agent.notifyChannels, {
      title: `${agent.name} 发来提醒`,
      body: lastAssistantText.slice(0, 1200),
      eventType: 'scheduled_reminder',
      agentId: agent.id,
      agentName: agent.name,
      sessionId,
      createdAt,
    });
  }
}

export async function runPostTurnTasks(params: {
  sessionId: string;
  isFirstTurn: boolean;
  initialUserText: string;
  lastUserText: string;
  lastAssistantText: string;
  isScheduled: boolean;
  agentId: string;
  pushSession: (sessionId: string) => void;
}): Promise<void> {
  const {
    sessionId,
    isFirstTurn,
    initialUserText,
    lastUserText,
    lastAssistantText,
    isScheduled,
    agentId,
    pushSession,
  } = params;

  if (isFirstTurn) {
    const smartTitle = await generateSmartTitle(initialUserText);
    if (smartTitle) {
      sessionStore.setTitle(sessionId, smartTitle);
      pushSession(sessionId);
    }
  }
  if (!isScheduled && lastAssistantText) {
    await reflectAfterTurn(lastUserText, lastAssistantText, agentId);
  }
  const compacted = await compactSessionIfNeeded(sessionId).catch(() => ({ compacted: false }));
  if (compacted.compacted) {
    pushSession(sessionId);
  }
}
