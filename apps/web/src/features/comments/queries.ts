import {
  commentListResponseSchema,
  commentSchema,
  commentSettingsSchema,
  commentSummarySchema,
  commentSyncResponseSchema,
  profileListResponseSchema,
  type Comment,
  type CommentListResponse,
  type CommentSettings,
  type CommentSummary,
  type CommentSyncResponse,
  type ReplyCommentRequest,
  type UpdateCommentSettingsRequest,
} from '@octopus/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch, type QueryParams } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useRealtimeStatus } from '@/lib/use-realtime';
import { BOX_STATUS, type CommentFilters } from './comments-url';

/**
 * Consultas e ações da aba Comentários (contracts/comments.ts). Todas as chaves ficam sob a raiz `comments`: o
 * evento `comment.updated` do tempo real refaz a lista, a contagem do selo e as preferências sozinho.
 */

export const COMMENTS_PAGE_SIZE = 10;

/** Releitura de segurança da contagem (os eventos são "melhor esforço"): mais curta sem o tempo real. */
export const SUMMARY_SAFETY_REFETCH = { liveMs: 120_000, offlineMs: 30_000 };

/** Parâmetros de GET /comments no formato do contrato (`commentListQuerySchema`); vazio não vai. */
export function commentListParams(filters: CommentFilters, page: number): QueryParams {
  const status = BOX_STATUS[filters.box];
  return {
    page,
    pageSize: COMMENTS_PAGE_SIZE,
    ...(status ? { status } : {}),
    ...(filters.network ? { network: filters.network } : {}),
    ...(filters.profileId ? { profileId: filters.profileId } : {}),
    ...(filters.search ? { search: filters.search } : {}),
  };
}

/** GET /comments — mais recentes primeiro. Ao trocar de página ou filtro a lista anterior fica até a nova chegar. */
export function useCommentList(filters: CommentFilters, page: number) {
  const params = commentListParams(filters, page);
  return useQuery({
    queryKey: queryKeys.comments.list(params),
    queryFn: ({ signal }): Promise<CommentListResponse> =>
      apiFetch('/comments', { query: params, schema: commentListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

/** GET /comments/summary — contagem por situação, última coleta e perfis sem permissão. Alimenta o selo do menu. */
export function useCommentSummary(options: { enabled?: boolean } = {}) {
  const live = useRealtimeStatus() === 'open';
  return useQuery({
    queryKey: queryKeys.comments.summary(),
    queryFn: ({ signal }): Promise<CommentSummary> =>
      apiFetch('/comments/summary', { schema: commentSummarySchema, signal }),
    enabled: options.enabled ?? true,
    refetchInterval: live ? SUMMARY_SAFETY_REFETCH.liveMs : SUMMARY_SAFETY_REFETCH.offlineMs,
  });
}

/** GET /comments/settings — preferências da área (coleta, sugestão automática, tom e lista de bloqueio). */
export function useCommentSettings() {
  return useQuery({
    queryKey: queryKeys.comments.settings(),
    queryFn: ({ signal }): Promise<CommentSettings> =>
      apiFetch('/comments/settings', { schema: commentSettingsSchema, signal }),
  });
}

/** PUT /comments/settings. Mudar a coleta ou a lista de bloqueio muda o que a aba mostra: tudo é relido. */
export function useUpdateCommentSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateCommentSettingsRequest): Promise<CommentSettings> =>
      apiFetch('/comments/settings', { method: 'PUT', body, schema: commentSettingsSchema }),
    onSuccess: (settings) => {
      client.setQueryData(queryKeys.comments.settings(), settings);
      void client.invalidateQueries({ queryKey: queryKeys.comments.all });
    },
  });
}

/** POST /comments/sync — pede a coleta agora (202). Os comentários novos chegam pelos eventos do tempo real. */
export function useSyncComments() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<CommentSyncResponse> =>
      apiFetch('/comments/sync', { method: 'POST', schema: commentSyncResponseSchema }),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.comments.summary() }),
  });
}

/** Troca o comentário nas listas em cache (a tela reflete a ação na hora) e manda reler lista e contagem. */
function applyComment(client: QueryClient, comment: Comment): void {
  client.setQueriesData<CommentListResponse>({ queryKey: ['comments', 'list'] }, (list) =>
    list ? { ...list, items: list.items.map((item) => (item.id === comment.id ? comment : item)) } : list,
  );
  void client.invalidateQueries({ queryKey: queryKeys.comments.all });
}

export type CommentAction =
  | { kind: 'suggest' }
  | { kind: 'reply'; body: ReplyCommentRequest }
  | { kind: 'ignore' }
  | { kind: 'restore' };

/**
 * POST /comments/:id/{suggest|reply|ignore|restore}. `reply` é a APROVAÇÃO: o texto do corpo é o que vai para a
 * rede. Nada é respondido sem passar por ela.
 */
export function useCommentAction(commentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: CommentAction): Promise<Comment> =>
      apiFetch(`/comments/${commentId}/${action.kind}`, {
        method: 'POST',
        ...(action.kind === 'reply' ? { body: action.body } : {}),
        schema: commentSchema,
      }),
    onSuccess: (comment) => applyComment(client, comment),
  });
}

const ALL_PROFILES: QueryParams = { onlyAvailable: 'false' };

/** GET /profiles?onlyAvailable=false — os perfis da área, para o filtro por perfil (inclusive os desconectados). */
export function useCommentProfiles() {
  return useQuery({
    queryKey: queryKeys.profiles.list(ALL_PROFILES),
    queryFn: ({ signal }) => apiFetch('/profiles', { query: ALL_PROFILES, schema: profileListResponseSchema, signal }),
    staleTime: 60_000,
  });
}
