import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { isApiError } from './api';
import { queryKeys } from './query-keys';

/** Repete só falhas passageiras (rede/5xx), no máximo 2 vezes; erros 4xx são definitivos. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (!isApiError(error)) return false;
  return error.isNetwork || error.status >= 500;
}

export function createQueryClient(): QueryClient {
  // Senha definida pelo Admin ainda não trocada: qualquer rota devolve PASSWORD_CHANGE_REQUIRED. Reler a
  // sessão faz o guarda de rota levar à tela de troca obrigatória.
  const onError = (error: unknown) => {
    if (isApiError(error) && error.code === 'PASSWORD_CHANGE_REQUIRED') {
      void client.invalidateQueries({ queryKey: queryKeys.session() });
    }
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        retry: shouldRetry,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
      mutations: { retry: false },
    },
  });
  return client;
}
