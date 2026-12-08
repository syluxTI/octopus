import { useSyncExternalStore } from 'react';

/** Assina uma media query. Fora do navegador (ou sem matchMedia) devolve `false`. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener('change', notify);
      return () => mql.removeEventListener('change', notify);
    },
    () =>
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(query).matches
        : false,
    () => false,
  );
}

/** Breakpoints do sistema (os do Tailwind): md = 768px, lg = 1024px. */
export const MEDIA = {
  md: '(min-width: 48rem)',
  lg: '(min-width: 64rem)',
  reducedMotion: '(prefers-reduced-motion: reduce)',
} as const;
