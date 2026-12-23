import type { RealtimeEvent, RealtimeEventType } from '@octopus/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { RealtimeClient, type RealtimeClientOptions, type RealtimeStatus } from './realtime';
import { invalidateAllAfterReconnect, invalidateDomains, REALTIME_INVALIDATIONS } from './realtime-invalidation';

export interface UseRealtimeOptions {
  /** false (sem sessão): não conecta. */
  enabled?: boolean;
  /**
   * Área de trabalho ativa: eventos de outra área são ignorados (cada evento traz `workspaceId`).
   * Sem isso, todo evento recebido vale.
   */
  workspaceId?: string | null | undefined;
  /** Só para testes: cria a conexão no lugar do EventSource do navegador. */
  createSource?: RealtimeClientOptions['createSource'];
  backoff?: RealtimeClientOptions['backoff'];
}

export interface RealtimeHandle {
  client: RealtimeClient;
  status: RealtimeStatus;
}

/**
 * Tempo real do Octopus (RF-14): mantém UMA conexão com `GET /stream` enquanto `enabled`.
 *  - evento recebido → refaz as consultas dos domínios afetados (REALTIME_INVALIDATIONS);
 *  - reconectou depois de uma queda → refaz todas as consultas (os eventos perdidos não voltam);
 *  - aba voltou ao primeiro plano ou a rede voltou → tenta reconectar na hora;
 *  - a página saiu de cena (navegação, cache de voltar/avançar) → fecha a conexão; se voltar, reabre.
 * Use uma vez, na casca autenticada (via <RealtimeProvider>); nas telas, use `useRealtimeEvent`.
 */
export function useRealtime({ enabled = true, workspaceId, createSource, backoff }: UseRealtimeOptions = {}): RealtimeHandle {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('idle');
  const workspaceRef = useRef(workspaceId);
  useEffect(() => {
    workspaceRef.current = workspaceId;
  }, [workspaceId]);

  const client = useMemo(
    () =>
      new RealtimeClient({
        onReconnect: () => invalidateAllAfterReconnect(queryClient),
        onStatusChange: setStatus,
        ...(createSource ? { createSource } : {}),
        ...(backoff ? { backoff } : {}),
      }),
    [queryClient, createSource, backoff],
  );

  useEffect(() => {
    const unsubscribe = client.subscribeAll((event) => {
      if (!isFromWorkspace(event, workspaceRef.current)) return;
      invalidateDomains(queryClient, REALTIME_INVALIDATIONS[event.type]);
    });
    if (enabled) client.start();
    const nudge = () => {
      if (document.visibilityState === 'visible') client.nudge();
    };
    // Saiu da página (ex.: foi ao login de uma rede): fecha a conexão; se o navegador devolver a mesma página
    // (voltar/avançar), reabre.
    const suspend = () => client.suspend();
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) client.nudge();
    };
    document.addEventListener('visibilitychange', nudge);
    window.addEventListener('online', nudge);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    return () => {
      document.removeEventListener('visibilitychange', nudge);
      window.removeEventListener('online', nudge);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      unsubscribe();
      client.stop();
    };
  }, [client, queryClient, enabled]);

  // Troca de área pelo ADMIN: reabre a conexão para o servidor filtrar pela área nova.
  useEffect(() => {
    client.syncWorkspace();
  }, [client, workspaceId]);

  return { client, status };
}

function isFromWorkspace(event: RealtimeEvent, workspaceId: string | null | undefined): boolean {
  return !workspaceId || event.workspaceId === workspaceId;
}

export interface RealtimeContextValue extends RealtimeHandle {
  workspaceId: string | null;
}

export const RealtimeContext = createContext<RealtimeContextValue | null>(null);

/**
 * Reage a um tipo de evento enquanto o componente estiver montado (ex.: atualizar a situação de um perfil na
 * tela Publicar sem esperar a consulta). Fora de um <RealtimeProvider> não faz nada.
 */
export function useRealtimeEvent<K extends RealtimeEventType>(
  type: K,
  handler: (event: Extract<RealtimeEvent, { type: K }>) => void,
): void {
  const context = useContext(RealtimeContext);
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  const client = context?.client;
  const workspaceId = context?.workspaceId ?? null;
  useEffect(() => {
    if (!client) return;
    return client.subscribe(type, (event) => {
      if (isFromWorkspace(event, workspaceId)) latest.current(event);
    });
  }, [client, type, workspaceId]);
}

/** Estado da conexão: 'open' quando os eventos estão chegando ao vivo. */
export function useRealtimeStatus(): RealtimeStatus {
  return useContext(RealtimeContext)?.status ?? 'idle';
}
