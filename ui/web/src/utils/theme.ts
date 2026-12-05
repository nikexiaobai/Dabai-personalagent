export type ThemeMode = 'blue' | 'violet' | 'dark';

export interface ThemeOption {
  id: ThemeMode;
  label: string;
  canvas: string;
  accent: string;
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: 'blue', label: '清透冰蓝', canvas: '#fcfdff', accent: '#4b83e8' },
  { id: 'violet', label: '雾蓝紫境', canvas: '#fcfcfd', accent: '#686de0' },
  { id: 'dark', label: '暮色暗紫', canvas: '#15151d', accent: '#9b8afb' },
];

const THEME_KEY = 'dabai.theme.v2';

export function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'blue';
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'blue' || saved === 'violet' || saved === 'dark') return saved;
  return 'blue';
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  if (mode === 'blue') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = mode;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', mode === 'dark' ? '#15151d' : '#fcfdff');
  }
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
