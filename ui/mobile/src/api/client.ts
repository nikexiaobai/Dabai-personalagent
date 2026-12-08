import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import EventSource from 'react-native-sse';
import type { AgentEvent } from '@dabai/shared';
import { createBrainClient, UnauthorizedError } from '@dabai/client';

/**
 * 移动端平台适配：brain 地址与令牌存 AsyncStorage、SSE 用 react-native-sse（支持请求头与轮询重连）。
 * 具体接口实现统一在 @dabai/client，本文件只负责平台胶水与原有导出名兼容。
 */
export { UnauthorizedError };

const STORAGE_URL_KEY = 'dabai.brain.url';
const STORAGE_TOKEN_KEY = 'dabai.brain.token';

let currentBaseUrl = detectDefaultBrainUrl();
let currentOwnerToken = '';

/**
 * 真机跑 Expo Go 时，自动从 hostUri 提取电脑局域网 IP，免去首启手动输入 IP
 */
export function detectDefaultBrainUrl(): string {
  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants as unknown as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
      .manifest2?.extra?.expoClient?.hostUri;

  if (hostUri) {
    const host = hostUri.split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return `http://${host}:8787`;
    }
  }
  return 'http://10.0.2.2:8787';
}

export async function loadConnectionConfig(): Promise<{ baseUrl: string; token: string }> {
  const [savedUrl, savedToken] = await Promise.all([
    AsyncStorage.getItem(STORAGE_URL_KEY),
    AsyncStorage.getItem(STORAGE_TOKEN_KEY),
  ]);
  currentBaseUrl = (savedUrl?.trim() || detectDefaultBrainUrl()).replace(/\/+$/, '');
  currentOwnerToken = savedToken?.trim() || '';
  return { baseUrl: currentBaseUrl, token: currentOwnerToken };
}

export async function saveConnectionConfig(baseUrl: string, token: string): Promise<void> {
  currentBaseUrl = (baseUrl.trim() || detectDefaultBrainUrl()).replace(/\/+$/, '');
  currentOwnerToken = token.trim();
  await Promise.all([
    AsyncStorage.setItem(STORAGE_URL_KEY, currentBaseUrl),
    AsyncStorage.setItem(STORAGE_TOKEN_KEY, currentOwnerToken),
  ]);
}

export function getConnectionConfig() {
  return { baseUrl: currentBaseUrl, token: currentOwnerToken };
}

const client = createBrainClient({
  getBaseUrl: () => currentBaseUrl,
  getToken: () => currentOwnerToken,
  createRequestId: () => `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  sseAuthMode: 'header',
  openEventStream: (url, eventTypes, { onData, onConnectionError }, options) => {
    const es = new EventSource<string>(url, {
      headers: currentOwnerToken ? { Authorization: `Bearer ${currentOwnerToken}` } : {},
      pollingInterval: options?.reconnectMs ?? 5000,
    });
    for (const type of eventTypes) {
      es.addEventListener(type, (e) => {
        const data = (e as { data?: string | null }).data;
        if (data) onData(data);
      });
    }
    es.addEventListener('error', (e) => {
      const data = (e as { data?: string | null }).data;
      if (!data) onConnectionError?.();
    });
    return () => {
      es.removeAllEventListeners();
      es.close();
    };
  },
});

export const {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  triggerAgent,
  markAgentRead,
  listSessions,
  getSession,
  createSession,
  deleteSession,
  sendPrompt,
  abortSession,
  listPendingApprovals,
  resolveApproval,
  listTasks,
  getTask,
  createTask,
  updateTask,
  dispatchTask,
  stopTask,
  deleteTask,
  clearCompletedTasks,
  listMemories,
  getMemoryDetail,
  saveMemory,
  deleteMemory,
  governMemories,
  getSystemHealth,
  getScreenLease,
  preemptScreenLease,
  resumeScreenLease,
  getModelSettings,
  updateModelSettings,
  resetModelSettings,
  testModelSettings,
  listChannels,
  testChannel,
  listMcpServers,
  upsertMcpServer,
  toggleMcpServer,
  deleteMcpServer,
  reloadMcpServers,
  getWechatStatus,
  startWechatLogin,
  submitWechatVerifyCode,
  cancelWechatLogin,
  reconnectWechat,
  logoutWechat,
  testWechatPush,
} = client;

export function subscribeSession(
  id: string,
  onEvent: (ev: AgentEvent) => void,
  onDisconnect?: (msg: string) => void,
): () => void {
  return client.subscribeSession(
    id,
    onEvent,
    () => onDisconnect?.(`连接中断，正在尝试重连 ${currentBaseUrl}`),
    { reconnectMs: 3000 },
  );
}

export const subscribeGlobalEvents: typeof client.subscribeGlobalEvents = (onEvent, options, onDisconnect) =>
  client.subscribeGlobalEvents(onEvent, { reconnectMs: 5000, ...options }, onDisconnect);
