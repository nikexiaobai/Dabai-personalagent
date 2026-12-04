import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import EventSource from 'react-native-sse';
import type { AgentEvent, SendPromptRequest, SessionSummary } from '@dabai/shared';

const STORAGE_URL_KEY = 'dabai.brain.url';
const STORAGE_TOKEN_KEY = 'dabai.brain.token';

let currentBaseUrl = detectDefaultBrainUrl();
let currentOwnerToken = '';

/**
 * 安卓真机跑 Expo Go 时，自动从 hostUri 提取电脑局域网 IP，免去首启手动输入 IP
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

function makeRequestId(): string {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (currentOwnerToken) headers.Authorization = `Bearer ${currentOwnerToken}`;
  return headers;
}

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${currentBaseUrl}${path}`, {
    ...init,
    headers: authHeaders(init?.headers as Record<string, string> | undefined),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `请求失败 (${res.status})`);
  }
  return (await res.json()) as T;
}

export const listSessions = async (): Promise<SessionSummary[]> =>
  (await jsonFetch<{ sessions: SessionSummary[] }>('/api/sessions')).sessions;

export const createSession = async (title?: string): Promise<SessionSummary> =>
  (
    await jsonFetch<{ session: SessionSummary }>('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    })
  ).session;

export const deleteSession = async (id: string): Promise<void> => {
  await fetch(`${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
};

export const sendPrompt = (id: string, body: SendPromptRequest) =>
  jsonFetch(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: makeRequestId(), ...body }),
  });

export const abortSession = async (id: string): Promise<void> => {
  await fetch(`${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}/abort`, {
    method: 'POST',
    headers: authHeaders(),
  });
};

type CustomEvents = 'session' | 'delta' | 'error' | 'ping';

/**
 * 基于 react-native-sse 订阅 Pi Durable 事件流（兼容安卓真机 Expo Go，免原生编译）
 */
export function subscribeSession(
  id: string,
  onEvent: (ev: AgentEvent) => void,
  onDisconnect?: (msg: string) => void,
): () => void {
  const tokenQuery = currentOwnerToken ? `?token=${encodeURIComponent(currentOwnerToken)}` : '';
  const url = `${currentBaseUrl}/api/sessions/${encodeURIComponent(id)}/events${tokenQuery}`;

  const es = new EventSource<CustomEvents>(url, {
    headers: authHeaders(),
    pollingInterval: 3000,
  });

  const handle = (e: { data?: string | null }) => {
    if (!e.data) return;
    try {
      onEvent(JSON.parse(e.data) as AgentEvent);
    } catch {
      // ignore malformed frame
    }
  };

  es.addEventListener('session', handle);
  es.addEventListener('delta', handle);
  es.addEventListener('error', (e) => {
    const data = (e as { data?: string | null }).data;
    if (data) {
      handle({ data });
    } else {
      onDisconnect?.(`连接中断，正在尝试重连 ${currentBaseUrl}`);
    }
  });

  return () => {
    es.removeAllEventListeners();
    es.close();
  };
}
