import type { ApiSettings } from '../types/agent';

const STORAGE_KEY = 'dabai_api_settings_v1';

const ENV_BASE_URL =
  typeof import.meta.env.VITE_API_BASE_URL === 'string'
    ? import.meta.env.VITE_API_BASE_URL.trim()
    : '';

const DEFAULT_SETTINGS: ApiSettings = {
  baseUrl: ENV_BASE_URL,
};

export function loadApiSettings(): ApiSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ApiSettings>;
    return {
      baseUrl:
        typeof parsed.baseUrl === 'string'
          ? parsed.baseUrl.trim()
          : ENV_BASE_URL,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveApiSettings(settings: ApiSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in private browsing modes
  }
}

export function buildEndpoint(baseUrl: string, path: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  if (!cleanBase) {
    return path;
  }
  return `${cleanBase}${path}`;
}
