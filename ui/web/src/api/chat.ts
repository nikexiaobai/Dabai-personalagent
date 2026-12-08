import { createBrainClient, UnauthorizedError } from '@dabai/client';

/**
 * 网页端平台适配：令牌存 localStorage、请求走 Vite 同源代理（baseUrl 为空）、SSE 用浏览器原生 EventSource。
 * 具体接口实现统一在 @dabai/client，本文件只负责平台胶水与原有导出名兼容。
 */
export { UnauthorizedError };

const OWNER_TOKEN_KEY = 'dabai.owner.token';
const unauthorizedListeners = new Set<() => void>();

export function onUnauthorizedError(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function bootstrapTokenFromUrl(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('token')?.trim();
  if (urlToken) {
    localStorage.setItem(OWNER_TOKEN_KEY, urlToken);
    params.delete('token');
    const qs = params.toString();
    const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);
  }
}

bootstrapTokenFromUrl();

export function getOwnerToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(OWNER_TOKEN_KEY)?.trim() || '';
}

export function setOwnerToken(token: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = token.trim();
  if (trimmed) localStorage.setItem(OWNER_TOKEN_KEY, trimmed);
  else localStorage.removeItem(OWNER_TOKEN_KEY);
}

const client = createBrainClient({
  getBaseUrl: () => '',
  getToken: getOwnerToken,
  createRequestId: () => crypto.randomUUID(),
  sseAuthMode: 'query',
  onUnauthorized: () => {
    unauthorizedListeners.forEach((fn) => fn());
  },
  openEventStream: (url, eventTypes, { onData, onConnectionError }) => {
    const es = new EventSource(url);
    const handleNamedEvent = (e: Event) => {
      const data = (e as MessageEvent<string>).data;
      if (data) onData(data);
    };
    const handleStreamError = (e: Event) => {
      const data = (e as MessageEvent<string>).data;
      if (!data && es.readyState !== EventSource.OPEN) {
        onConnectionError?.();
      }
    };
    eventTypes.forEach((t) => es.addEventListener(t, handleNamedEvent));
    es.addEventListener('error', handleStreamError);
    return () => {
      eventTypes.forEach((t) => es.removeEventListener(t, handleNamedEvent));
      es.removeEventListener('error', handleStreamError);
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
  subscribeSession,
  subscribeGlobalEvents,
} = client;
