import type {
  ChatMessage,
  HealthResponse,
  MemoryResponse,
  SessionSummary,
  SseEvent,
  ToolRunRecord,
  UiMessage,
} from '../types/agent';
import { LiveApiClient } from './client';
import { loadApiSettings, saveApiSettings } from './config';

function mapBackendMessagesToUi(messages: ChatMessage[]): UiMessage[] {
  const result: UiMessage[] = [];
  const toolRunMap = new Map<string, ToolRunRecord>();

  for (const msg of messages) {
    if (msg.role === 'system') continue;

    if (msg.role === 'user') {
      result.push({
        id: msg.id,
        role: 'user',
        content: msg.content,
        createdAt: msg.createdAt,
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const toolRuns: ToolRunRecord[] = (msg.toolCalls ?? []).map((call) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(call.arguments) as Record<string, unknown>;
        } catch {
          parsedArgs = { raw: call.arguments };
        }
        const record: ToolRunRecord = {
          callId: call.id,
          tool: call.name,
          tier: call.name === 'write_file' || call.name === 'run_bash' ? 'confirm' : 'auto',
          args: parsedArgs,
          status: 'success',
          startedAt: new Date(msg.createdAt).getTime(),
          finishedAt: new Date(msg.createdAt).getTime(),
        };
        toolRunMap.set(call.id, record);
        return record;
      });

      const last = result[result.length - 1];
      if (last && last.role === 'assistant' && !last.content && toolRuns.length > 0) {
        last.toolRuns = [...(last.toolRuns ?? []), ...toolRuns];
        if (msg.content) {
          last.content = msg.content;
        }
      } else {
        result.push({
          id: msg.id,
          role: 'assistant',
          content: msg.content,
          createdAt: msg.createdAt,
          toolRuns: toolRuns.length > 0 ? toolRuns : undefined,
        });
      }
      continue;
    }

    if (msg.role === 'tool' && msg.toolCallId) {
      const target = toolRunMap.get(msg.toolCallId);
      if (target) {
        target.output = msg.content;
      }
    }
  }

  return result;
}

class AgentService {
  private settings = loadApiSettings();
  private liveClient = new LiveApiClient(this.settings.baseUrl);

  getSettings() {
    return { ...this.settings };
  }

  updateSettings(next: { baseUrl: string }) {
    this.settings = {
      baseUrl: next.baseUrl.trim(),
    };
    this.liveClient.setBaseUrl(this.settings.baseUrl);
    saveApiSettings(this.settings);
    return this.getSettings();
  }

  async checkHealth(): Promise<HealthResponse> {
    return this.liveClient.checkHealth();
  }

  async listSessions(): Promise<SessionSummary[]> {
    return this.liveClient.listSessions();
  }

  async createSession(title?: string): Promise<SessionSummary> {
    return this.liveClient.createSession(title);
  }

  async getSessionMessages(id: string): Promise<UiMessage[]> {
    const res = await this.liveClient.getSession(id);
    return mapBackendMessagesToUi(res.messages);
  }

  async deleteSession(id: string): Promise<void> {
    await this.liveClient.deleteSession(id);
  }

  async getMemory(): Promise<MemoryResponse> {
    return this.liveClient.getMemory();
  }

  async saveMemory(content: string): Promise<void> {
    await this.liveClient.saveMemory(content);
  }

  async submitConfirm(id: string, approved: boolean): Promise<void> {
    await this.liveClient.submitConfirm(id, approved);
  }

  async streamChat(
    sessionId: string,
    message: string,
    onEvent: (event: SseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.liveClient.streamChat(sessionId, message, onEvent, signal);
  }
}

export const agentService = new AgentService();
