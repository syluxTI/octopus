import { useCallback, useEffect, useState } from 'react';

/**
 * Contagem regressiva do bloqueio temporário de login (ACCOUNT_LOCKED → retryAfterSeconds).
 * Calcula pelo relógio (não por quantos "tiques" ocorreram): continua certa se a aba ficar em segundo plano.
 */
export function useLockCountdown(): { remaining: number; start: (seconds: number) => void; clear: () => void } {
  const [state, setState] = useState<{ until: number; now: number } | null>(null);

  useEffect(() => {
    if (!state || state.now >= state.until) return;
    const timer = window.setTimeout(() => {
      setState((current) => (current ? { ...current, now: Date.now() } : current));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const start = useCallback((seconds: number) => {
    const now = Date.now();
    setState({ until: now + seconds * 1000, now });
  }, []);
  const clear = useCallback(() => setState(null), []);

  const remaining = state ? Math.max(0, Math.ceil((state.until - state.now) / 1000)) : 0;
  return { remaining, start, clear };
}
