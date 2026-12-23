import {
  adaptTextResponseSchema,
  createPublicationsResponseSchema,
  mediaAssetSchema,
  mediaListResponseSchema,
  publicationDetailSchema,
  type AdaptTextRequest,
  type AdaptTextResponse,
  type CreatePublicationsRequest,
  type CreatePublicationsResponse,
  type MediaAsset,
  type MediaListResponse,
  type PublicationDetail,
} from '@octopus/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, isApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/**
 * Consultas e ações da aba Publicar (contracts/media.ts e contracts/publications.ts). As chaves usam as raízes
 * `media`, `publications` e `profiles`: o tempo real refaz essas consultas (miniatura pronta, conexão que mudou).
 */

// ── Mídia ────────────────────────────────────────────────────────────────────
export const LIBRARY_PAGE_SIZE = 12;
/** Por quanto tempo vale esperar a miniatura de um vídeo novo. */
const THUMBNAIL_WAIT_MS = 3 * 60_000;

/** GET /media?status=READY — vídeos já enviados antes, para escolher sem subir de novo. */
export function useReadyMedia(params: { search: string; page: number }, enabled: boolean) {
  const query = { status: 'READY', search: params.search.trim(), page: params.page, pageSize: LIBRARY_PAGE_SIZE };
  return useQuery({
    queryKey: queryKeys.media.list(query),
    queryFn: ({ signal }): Promise<MediaListResponse> => apiFetch('/media', { query, schema: mediaListResponseSchema, signal }),
    enabled,
    placeholderData: keepPreviousData,
  });
}

function fetchMedia(id: string, signal?: AbortSignal): Promise<MediaAsset> {
  return apiFetch(`/media/${id}`, { schema: mediaAssetSchema, signal });
}

/**
 * GET /media/:id de um vídeo do lote: começa com o que a conclusão do envio devolveu e é refeita quando o tempo
 * real avisa (`media.updated`) — é assim que a miniatura aparece quando fica pronta.
 */
export function useDraftMedia(asset: MediaAsset) {
  return useQuery({
    queryKey: queryKeys.media.detail(asset.id),
    queryFn: ({ signal }) => fetchMedia(asset.id, signal),
    initialData: asset,
    // Vídeo recém-enviado ainda sem miniatura: confere de tempos em tempos, caso o aviso do tempo real se perca.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || data.thumbnailUrl) return false;
      return Date.now() - Date.parse(data.createdAt) < THUMBNAIL_WAIT_MS ? 8000 : false;
    },
  });
}

// ── Texto por IA (RF-09, RF-10) ──────────────────────────────────────────────
/** POST /texts/adapt — a versão de cada destino. Sem chave de IA o servidor devolve a cópia (`aiGenerated: false`). */
export function useAdaptText() {
  return useMutation({
    mutationFn: (body: AdaptTextRequest): Promise<AdaptTextResponse> =>
      apiFetch('/texts/adapt', { method: 'POST', body, schema: adaptTextResponseSchema }),
  });
}

// ── Publicar (RF-12, RF-13) ──────────────────────────────────────────────────
/** POST /publications — cria o lote inteiro com um clique. Nada é criado se algo for recusado. */
export function useCreatePublications() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreatePublicationsRequest): Promise<CreatePublicationsResponse> =>
      apiFetch('/publications', { method: 'POST', body, schema: createPublicationsResponseSchema }),
    onSuccess: () => {
      // A página do lote busca tudo de novo (a criação não emite `target.updated`).
      void client.invalidateQueries({ queryKey: queryKeys.publications.all });
      void client.invalidateQueries({ queryKey: queryKeys.media.all });
    },
    // A recusa costuma significar que a tela está desatualizada (perfil expirou, vídeo saiu da biblioteca).
    onError: () => {
      void client.invalidateQueries({ queryKey: queryKeys.blocks.all });
      void client.invalidateQueries({ queryKey: queryKeys.profiles.all });
      void client.invalidateQueries({ queryKey: queryKeys.media.all });
    },
  });
}

// ── Reutilizar (RF-25) ───────────────────────────────────────────────────────
export interface ReuseSource {
  publication: PublicationDetail;
  /** O vídeo da publicação, se ainda existe, está pronto e o arquivo não foi removido. */
  media: MediaAsset | null;
  /** O arquivo do vídeo foi removido para liberar espaço (decisão P6): só o texto pode ser reaproveitado. */
  purged: boolean;
}

/** GET /publications/:id + GET /media/:id — o vídeo e o texto-base de uma publicação, para abrir Publicar com eles. */
export function useReuseSource(publicationId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.publications.detail(publicationId ?? ''), 'reuse'] as const,
    queryFn: async ({ signal }): Promise<ReuseSource> => {
      const publication: PublicationDetail = await apiFetch(`/publications/${publicationId ?? ''}`, {
        schema: publicationDetailSchema,
        signal,
      });
      if (publication.media.purgedAt != null) return { publication, media: null, purged: true };
      try {
        const media = await fetchMedia(publication.media.id, signal);
        if (media.purgedAt != null) return { publication, media: null, purged: true };
        return { publication, media: media.status === 'READY' ? media : null, purged: false };
      } catch (error) {
        // O vídeo foi apagado da biblioteca: ainda dá para reaproveitar o texto.
        if (isApiError(error) && error.status === 404) return { publication, media: null, purged: false };
        // 410 MEDIA_PURGED: o arquivo foi removido para liberar espaço.
        if (isApiError(error) && error.code === 'MEDIA_PURGED') return { publication, media: null, purged: true };
        throw error;
      }
    },
    enabled: publicationId !== null,
    staleTime: 0,
    gcTime: 0,
  });
}
