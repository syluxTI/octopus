import {
  profileListResponseSchema,
  publicationListResponseSchema,
  type PublicationListResponse,
} from '@octopus/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiFetch, type QueryParams } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useRealtimeStatus } from '@/lib/use-realtime';
import type { LibraryFilters } from './library-url';

/**
 * Consultas próprias da Biblioteca (contracts/publications.ts). O detalhe e as ações (reenviar, cancelar, alterar
 * a data da agendada) vêm de `@/features/publications`. As chaves ficam sob a raiz `publications`: os eventos
 * `target.updated` e `publication.updated` do tempo real refazem a lista sozinhos.
 */

/** Itens por página: fecha linhas inteiras na grade de 1, 2 e 3 colunas. */
export const LIBRARY_PAGE_SIZE = 12;

/** Releitura de segurança da lista enquanto houver publicação saindo (os eventos são "melhor esforço"). */
export const LIST_SAFETY_REFETCH = { liveMs: 15_000, offlineMs: 5_000 };

/** Parâmetros de GET /publications no formato do contrato (`publicationListQuerySchema`); vazio não vai. */
export function listParams(filters: LibraryFilters, page: number): QueryParams {
  return {
    page,
    pageSize: LIBRARY_PAGE_SIZE,
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.destination ? { destination: filters.destination } : {}),
    ...(filters.profileId ? { profileId: filters.profileId } : {}),
  };
}

/**
 * GET /publications — o histórico, do mais recente para o mais antigo (RF-22, RF-24). Ao trocar de página ou de
 * filtro a lista anterior continua na tela até a nova chegar (sem piscar esqueletos).
 */
export function useLibraryList(filters: LibraryFilters, page: number) {
  const live = useRealtimeStatus() === 'open';
  const params = listParams(filters, page);
  return useQuery({
    queryKey: queryKeys.publications.list(params),
    queryFn: ({ signal }): Promise<PublicationListResponse> =>
      apiFetch('/publications', { query: params, schema: publicationListResponseSchema, signal }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => item.status === 'PROCESSING')
        ? live
          ? LIST_SAFETY_REFETCH.liveMs
          : LIST_SAFETY_REFETCH.offlineMs
        : false,
  });
}

const ALL_PROFILES: QueryParams = { onlyAvailable: 'false' };

/**
 * GET /profiles?onlyAvailable=false — todos os perfis da área, inclusive os desconectados: o histórico pode ter
 * sido publicado em um perfil que hoje não recebe mais publicações.
 */
export function useLibraryProfiles() {
  return useQuery({
    queryKey: queryKeys.profiles.list(ALL_PROFILES),
    queryFn: ({ signal }) =>
      apiFetch('/profiles', { query: ALL_PROFILES, schema: profileListResponseSchema, signal }),
    staleTime: 60_000,
  });
}
