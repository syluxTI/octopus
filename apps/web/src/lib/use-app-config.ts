import { appConfigResponseSchema, type AppConfigResponse } from '@octopus/shared';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from './api';
import { queryKeys } from './query-keys';

/** GET /config — o que a interface precisa saber do servidor (simulação, IA, redes configuradas, limite de vídeo). */
export function useAppConfig() {
  return useQuery({
    queryKey: queryKeys.config(),
    queryFn: ({ signal }): Promise<AppConfigResponse> => apiFetch('/config', { schema: appConfigResponseSchema, signal }),
    staleTime: 10 * 60_000,
  });
}
