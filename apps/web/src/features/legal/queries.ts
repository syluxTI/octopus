import { legalInfoResponseSchema, type LegalInfoResponse } from '@octopus/shared';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/**
 * GET /public/legal — nome do sistema, quem opera, e-mail de contato e endereço público. Rota sem sessão: um 401
 * aqui nunca leva ao login e a chamada não carrega a área de trabalho.
 */
export function useLegalInfo() {
  return useQuery({
    queryKey: queryKeys.legal(),
    queryFn: ({ signal }): Promise<LegalInfoResponse> =>
      apiFetch('/public/legal', { schema: legalInfoResponseSchema, signal, onUnauthorized: 'throw', workspace: false }),
    staleTime: 10 * 60_000,
  });
}
