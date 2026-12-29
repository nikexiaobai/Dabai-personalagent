import { useCallback, useEffect, useState } from 'react';

export interface DabaiAvatarOption {
  id: string;
  src: string;
  label: string;
  objectPosition: string;
}

export const DABAI_AVATARS: DabaiAvatarOption[] = [
  {
    id: 'default',
    src: '/avatar.jpg',
    label: '节日招手',
    objectPosition: 'center 25%',
  },
  {
    id: 'classic',
    src: '/avatar-classic.jpg',
    label: '经典俏皮',
    objectPosition: 'center 20%',
  },
  {
    id: 'stare',
    src: '/avatar-stare.png',
    label: '专注盯盯',
    objectPosition: 'center center',
  },
];

const STORAGE_KEY = 'dabai_avatar_index_v1';
const cachedBlobUrls = new Map<string, string>();
let preloadPromise: Promise<void> | null = null;

function preloadAvatars(): Promise<void> {
  if (preloadPromise) return preloadPromise;

  preloadPromise = Promise.all(
    DABAI_AVATARS.map(async (item) => {
      if (cachedBlobUrls.has(item.src)) return;
      try {
        const res = await fetch(item.src);
        if (!res.ok) return;
        const blob = await res.blob();
        cachedBlobUrls.set(item.src, URL.createObjectURL(blob));
      } catch {
        // Fallback to direct public path if fetch fails
      }
    }),
  ).then(() => undefined);

  return preloadPromise;
}

function loadInitialIndex(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return 0;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed < DABAI_AVATARS.length) {
      return parsed;
    }
    return 0;
  } catch {
    return 0;
  }
}

export function useAvatar() {
  const [index, setIndex] = useState<number>(loadInitialIndex);
  const [, setCacheVersion] = useState(0);

  useEffect(() => {
    let mounted = true;
    void preloadAvatars().then(() => {
      if (mounted) {
        setCacheVersion((v) => v + 1);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const baseAvatar = DABAI_AVATARS[index] ?? DABAI_AVATARS[0];
  const resolvedSrc = cachedBlobUrls.get(baseAvatar.src) ?? baseAvatar.src;
  const avatar: DabaiAvatarOption = {
    ...baseAvatar,
    src: resolvedSrc,
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(index));
    } catch {
      // Ignore storage errors
    }

    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) {
      link.href = resolvedSrc;
      link.type = baseAvatar.src.endsWith('.png') ? 'image/png' : 'image/jpeg';
    }
  }, [index, baseAvatar.src, resolvedSrc]);

  const cycleAvatar = useCallback(() => {
    setIndex((prev) => (prev + 1) % DABAI_AVATARS.length);
  }, []);

  return {
    avatar,
    avatarIndex: index,
    totalAvatars: DABAI_AVATARS.length,
    cycleAvatar,
  };
}
