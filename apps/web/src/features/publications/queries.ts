import {
  publicationBatchResponseSchema,
  publicationDetailSchema,
  type PublicationBatchResponse,
  type PublicationDetail,
  type UpdatePublicationRequest,
} from '@octopus/shared';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useRealtimeStatus } from '@/lib/use-realtime';
import { getSelectedWorkspaceId } from '@/lib/workspace';
import { BurstGate } from './burst-gate';
import { failedCount, nextSafetyRefetch } from './tracking';

/**
 * Consultas e ações do acompanhamento (contracts/publications.ts). As chaves ficam sob a raiz `publications`:
 * os eventos `target.updated` e `publication.updated` do tempo real refazem as leituras sozinhos.
 */

// ── Leituras em rajada ───────────────────────────────────────────────────────
/** Intervalo mínimo entre duas leituras da mesma consulta: a tela anda no máximo ~4 vezes por segundo. */
export const MIN_REFETCH_GAP_MS = 250;

const gates = new WeakMap<QueryClient, Map<string, BurstGate<unknown>>>();

/** Leitura pelo portão da consulta (burst-gate.ts): uma requisição por vez, mesmo com um evento atrás do outro. */
function gatedRead<T>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  load: () => Promise<T>,
): Promise<T> {
  let byKey = gates.get(client);
  if (!byKey) {
    byKey = new Map();
    gates.set(client, byKey);
  }
  // Um portão por consulta E por área de trabalho: a leitura que saiu na área anterior nunca entrega a resposta
  // dela à tela da área nova (a chave da consulta é a mesma nas duas).
  const id = JSON.stringify([getSelectedWorkspaceId(), queryKey]);
  let gate = byKey.get(id) as BurstGate<T> | undefined;
  if (!gate) {
    gate = new BurstGate<T>({
      load,
      minGapMs: MIN_REFETCH_GAP_MS,
      onSuperseded: (data) => void client.setQueryData(queryKey, data),
    });
    byKey.set(id, gate as BurstGate<unknown>);
  }
  return gate.request(signal);
}

// ── Consultas ────────────────────────────────────────────────────────────────
/**
 * GET /publications/batches/:batchId — as publicações de um lote, com as entregas. Enquanto houver entrega em
 * aberto relê sozinha (releitura de segurança dos eventos) e para quando tudo termina.
 */
export function usePublicationBatch(batchId: string | null | undefined) {
  const live = useRealtimeStatus() === 'open';
  return useQuery({
    queryKey: queryKeys.publications.batch(batchId ?? ''),
    queryFn: ({ client, queryKey, signal }): Promise<PublicationBatchResponse> =>
      gatedRead(client, queryKey, signal, () =>
        apiFetch(`/publications/batches/${encodeURIComponent(batchId ?? '')}`, {
          schema: publicationBatchResponseSchema,
        }),
      ),
    enabled: Boolean(batchId),
    refetchInterval: (query) => nextSafetyRefetch(query.state.data?.publications, Date.now(), live),
  });
}

/** GET /publications/:id — uma publicação com textos e entregas (RF-14, RF-23), com a mesma releitura de segurança. */
export function usePublication(id: string | null | undefined) {
  const live = useRealtimeStatus() === 'open';
  return useQuery({
    queryKey: queryKeys.publications.detail(id ?? ''),
    queryFn: ({ client, queryKey, signal }): Promise<PublicationDetail> =>
      gatedRead(client, queryKey, signal, () =>
        apiFetch(`/publications/${encodeURIComponent(id ?? '')}`, { schema: publicationDetailSchema }),
      ),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      nextSafetyRefetch(query.state.data ? [query.state.data] : undefined, Date.now(), live),
  });
}

// ── Ações ────────────────────────────────────────────────────────────────────
/**
 * Coloca a publicação devolvida por uma ação no detalhe e no lote em cache, para a tela refletir a resposta
 * antes da releitura. Uma resposta fora do formato do contrato não entra no cache (a releitura resolve).
 */
function putPublication(client: QueryClient, response: unknown): PublicationDetail | null {
  const parsed = publicationDetailSchema.safeParse(response);
  if (!parsed.success) return null;
  const detail = parsed.data;
  // Uma leitura que saiu antes da ação não pode trazer a situação antiga de volta.
  for (const gate of gates.get(client)?.values() ?? []) gate.markRunningStale();
  client.setQueryData(queryKeys.publications.detail(detail.id), detail);
  if (detail.batchId) {
    client.setQueryData<PublicationBatchResponse>(queryKeys.publications.batch(detail.batchId), (current) =>
      current
        ? {
            ...current,
            publications: current.publications.map((item) => (item.id === detail.id ? detail : item)),
          }
        : current,
    );
  }
  return detail;
}

/** Biblioteca, lote, detalhe e o cartão de publicações do Dashboard. Também na recusa: a tela estava desatualizada. */
function invalidatePublications(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: queryKeys.publications.all });
  void client.invalidateQueries({ queryKey: queryKeys.dashboard.all });
}

const post = (path: string): Promise<PublicationDetail> =>
  apiFetch(path, { method: 'POST', schema: publicationDetailSchema });

/** POST /publications/:id/retry-failed — recoloca na fila só as entregas com erro (RF-15). */
export function useRetryFailed() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (publicationId: string) => post(`/publications/${publicationId}/retry-failed`),
    onSuccess: (detail) => void putPublication(client, detail),
    onSettled: () => invalidatePublications(client),
  });
}

/** POST /publications/:id/targets/:targetId/retry — recoloca na fila UMA entrega com erro. */
export function useRetryTarget() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ publicationId, targetId }: { publicationId: string; targetId: string }) =>
      post(`/publications/${publicationId}/targets/${targetId}/retry`),
    onSuccess: (detail) => void putPublication(client, detail),
    onSettled: () => invalidatePublications(client),
  });
}

/** POST /publications/:id/cancel — cancela as entregas que ainda não saíram. */
export function useCancelPublication() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (publicationId: string) => post(`/publications/${publicationId}/cancel`),
    onSuccess: (detail) => void putPublication(client, detail),
    onSettled: () => invalidatePublications(client),
  });
}

/**
 * PATCH /publications/:id — altera uma publicação agendada que ainda não começou a sair (data e hora; textos).
 * Como nas outras ações, a resposta entra no detalhe e no lote em cache, e uma leitura que saiu antes da gravação
 * não traz a situação antiga de volta.
 */
export function useUpdatePublication() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ publicationId, ...body }: { publicationId: string } & UpdatePublicationRequest) =>
      apiFetch<PublicationDetail>(`/publications/${encodeURIComponent(publicationId)}`, {
        method: 'PATCH',
        body,
        schema: publicationDetailSchema,
      }),
    onSuccess: (detail) => void putPublication(client, detail),
    onSettled: () => invalidatePublications(client),
  });
}

export interface RetryBatchResult {
  /** Entregas que voltaram para a fila, somando as publicações atendidas. */
  requeued: number;
  /** Publicações em que o reenvio foi recusado, com o erro de cada uma. */
  refused: { publication: PublicationDetail; error: unknown }[];
}

/**
 * Reenvia as falhas de várias publicações (as do lote que têm entrega com erro): um `retry-failed` para cada
 * uma. Nunca rejeita: o que foi recusado volta em `refused`, para a tela explicar publicação por publicação.
 */
export function useRetryFailedMany() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (publications: readonly PublicationDetail[]): Promise<RetryBatchResult> => {
      const result: RetryBatchResult = { requeued: 0, refused: [] };
      const settled = await Promise.allSettled(
        publications.map((publication) => post(`/publications/${publication.id}/retry-failed`)),
      );
      settled.forEach((outcome, index) => {
        const publication = publications[index];
        if (!publication) return;
        if (outcome.status === 'rejected') {
          result.refused.push({ publication, error: outcome.reason });
          return;
        }
        const updated = putPublication(client, outcome.value);
        const before = failedCount(publication);
        result.requeued += updated ? Math.max(0, before - failedCount(updated)) : before;
      });
      return result;
    },
    onSettled: () => invalidatePublications(client),
  });
}
