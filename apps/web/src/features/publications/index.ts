/**
 * PUBLICAÇÕES E ENTREGAS — peças reutilizáveis de "uma publicação e suas entregas" (RF-14, RF-15, RF-23).
 * A página do lote (`pages/BatchPage.tsx`) e a Biblioteca importam daqui.
 *
 * Consultas (chaves sob `publications`: os eventos do tempo real refazem as leituras; enquanto houver entrega em
 * aberto há também uma releitura de segurança, que para quando tudo termina):
 *   usePublication(id)            GET /publications/:id — uma publicação com textos e entregas.
 *   usePublicationBatch(batchId)  GET /publications/batches/:batchId — as publicações de um lote.
 *
 * Ações (devolvem a publicação atualizada, já colocada no cache do detalhe e do lote):
 *   useRetryFailed()              POST /publications/:id/retry-failed — reenvia só as entregas com erro.
 *   useRetryTarget()              POST /publications/:id/targets/:targetId/retry — reenvia uma entrega.
 *   useCancelPublication()        POST /publications/:id/cancel — cancela o que ainda não saiu.
 *   useUpdatePublication()        PATCH /publications/:id — altera a agendada (data e hora; textos).
 *   useRetryFailedMany()          `retry-failed` para várias publicações (as do lote com falha); não rejeita:
 *                                 devolve quantas entregas voltaram para a fila e o que foi recusado.
 *
 * Componentes (`now` = momento da leitura, ex.: `dataUpdatedAt` da consulta):
 *   <PublicationTargets>          Lista das entregas de UMA publicação, por bloco, com filtro pelos grupos e as
 *                                 ações (reenviar falhas, reenviar uma entrega, cancelar com confirmação) e os
 *                                 avisos de NOTHING_TO_RETRY, PUBLICATION_INVALID_STATE e CONNECTION_EXPIRED.
 *   <PublicationSituation>        Pílula da situação geral + quando foi ou será publicada (Brasília).
 *   <TargetCountsSummary>         Contagem nos três grupos (na fila, publicado, com erro): `variant="inline"`
 *                                 (uma linha) ou `"stats"` (números grandes, barra e "o que ainda falta").
 *   <PublicationThumb>            Miniatura vertical (9:16) do vídeo, com substituto quando não há imagem.
 *   <PublicationOptionsNote>      Opções ligadas ao criar (texto diferente em cada perfil, intervalo entre perfis).
 *
 * Regras de apresentação sem componente:
 *   describeTarget(target, mode, hoje, intervalo)   pílula e complemento de uma entrega.
 *   isMediaPurged(media)   o arquivo do vídeo foi removido para liberar espaço (não reproduz nem reutiliza).
 *   describeActionError(erro, ação, entregas)   aviso para a recusa de uma ação.
 *   countTargets · sumCounts · remainingText · publicationWhenText · destinationText · groupByBlock
 */
export { usePublication, usePublicationBatch } from './queries';
export {
  useCancelPublication,
  useRetryFailed,
  useRetryFailedMany,
  useRetryTarget,
  useUpdatePublication,
  type RetryBatchResult,
} from './queries';

export { PublicationTargets, type PublicationTargetsProps } from './components/PublicationTargets';
export { PublicationSituation, type PublicationSituationProps } from './components/PublicationSituation';
export { TargetCountsSummary, type TargetCountsSummaryProps } from './components/TargetCountsSummary';
export { PublicationThumb, type PublicationThumbProps } from './components/PublicationThumb';
export { PublicationOptionsNote, type PublicationOptionsNoteProps } from './components/PublicationOptionsNote';

export { describeActionError, type ActionNotice, type PublicationAction } from './action-errors';
export {
  countTargets,
  describeTarget,
  destinationText,
  groupByBlock,
  isMediaPurged,
  MEDIA_PURGED_MESSAGE,
  MEDIA_PURGED_REUSE_REASON,
  publicationOptionNotes,
  publicationWhenText,
  remainingText,
  sumCounts,
  type TargetFilter,
  type TargetGroup,
  type TargetView,
} from './tracking';
