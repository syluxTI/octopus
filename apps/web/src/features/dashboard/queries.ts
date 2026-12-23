import {
  dashboardSummarySchema,
  dashboardTimeseriesSchema,
  dashboardTopVideosSchema,
  type DashboardQuery,
  type DashboardSummary,
  type DashboardTimeseries,
  type DashboardTopVideos,
} from '@octopus/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import type { TopVideosSort } from './filters';

/**
 * Consultas do Dashboard (contracts/dashboard.ts). As chaves ficam sob a raiz `dashboard`: o tempo real refaz
 * as três a cada `metrics.updated` (e `publication.updated`). Ao trocar um filtro, o resultado anterior
 * continua na tela até o novo chegar (`isPlaceholderData`), sem voltar aos esqueletos.
 */

/** GET /dashboard/summary — totais, período anterior, quebra por destino e métricas indisponíveis. */
export function useDashboardSummary(query: DashboardQuery) {
  return useQuery({
    queryKey: queryKeys.dashboard.summary({ ...query }),
    queryFn: ({ signal }): Promise<DashboardSummary> =>
      apiFetch('/dashboard/summary', { query: { ...query }, schema: dashboardSummarySchema, signal }),
    placeholderData: keepPreviousData,
  });
}

/** GET /dashboard/timeseries — um item por dia do período. */
export function useDashboardTimeseries(query: DashboardQuery) {
  return useQuery({
    queryKey: queryKeys.dashboard.timeseries({ ...query }),
    queryFn: ({ signal }): Promise<DashboardTimeseries> =>
      apiFetch('/dashboard/timeseries', { query: { ...query }, schema: dashboardTimeseriesSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

/** GET /dashboard/top-videos — vídeos de melhor desempenho, na ordem pedida. */
export function useDashboardTopVideos(query: DashboardQuery, sort: TopVideosSort) {
  const params = { ...query, sort };
  return useQuery({
    queryKey: queryKeys.dashboard.topVideos(params),
    queryFn: ({ signal }): Promise<DashboardTopVideos> =>
      apiFetch('/dashboard/top-videos', { query: params, schema: dashboardTopVideosSchema, signal }),
    placeholderData: keepPreviousData,
  });
}
