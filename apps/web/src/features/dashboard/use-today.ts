import { appDay } from '@octopus/shared';
import { useSyncExternalStore } from 'react';

const CHECK_EVERY_MS = 60_000;

function subscribeToClock(notify: () => void): () => void {
  const timer = setInterval(notify, CHECK_EVERY_MS);
  return () => clearInterval(timer);
}

const readToday = (): string => appDay(Date.now());

/**
 * Hoje no calendário de Brasília ("2026-12-02"). Confere o relógio a cada minuto: com a aba aberta na virada
 * do dia (ou do mês), o período padrão acompanha.
 */
export function useToday(): string {
  return useSyncExternalStore(subscribeToClock, readToday, readToday);
}
