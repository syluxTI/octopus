import { z } from 'zod';
import { QUEUES, type QueueName } from './topology.js';

/**
 * Mensagens das filas. Carregam só identificadores: o estado (situação, tentativas, `dueAt`) fica no banco, que
 * é a fonte da verdade — o consumidor relê o registro e decide o que fazer. Campos desconhecidos são ignorados
 * (uma versão mais nova pode acrescentar campos sem que a antiga mande a mensagem para a fila morta).
 */
const id = z.uuid();

/** `publicar.*`: uma entrega (perfil + destino) a publicar. */
export const publishMessageSchema = z.object({ targetId: id });
/** `midia.processar`: um vídeo recém-enviado (miniatura e metadados). */
export const mediaProcessMessageSchema = z.object({ mediaAssetId: id });
/** `metricas.coletar`: os números de uma entrega publicada (`target`) ou de um perfil (`profile`). */
export const metricsCollectMessageSchema = z.object({ kind: z.enum(['target', 'profile']), id });
/** `tokens.renovar`: uma conta conectada cujo acesso está perto de expirar. */
export const tokensRefreshMessageSchema = z.object({ socialAccountId: id });
/** `comentarios.coletar`: os comentários de uma entrega publicada. */
export const commentsCollectMessageSchema = z.object({ targetId: id });
/** `comentarios.responder`: a resposta aprovada de um comentário. */
export const commentsReplyMessageSchema = z.object({ commentId: id });

export const QUEUE_MESSAGE_SCHEMAS = {
  [QUEUES.PUBLISH_INSTAGRAM]: publishMessageSchema,
  [QUEUES.PUBLISH_FACEBOOK]: publishMessageSchema,
  [QUEUES.PUBLISH_TIKTOK]: publishMessageSchema,
  [QUEUES.PUBLISH_YOUTUBE]: publishMessageSchema,
  [QUEUES.MEDIA_PROCESS]: mediaProcessMessageSchema,
  [QUEUES.METRICS_COLLECT]: metricsCollectMessageSchema,
  [QUEUES.TOKENS_REFRESH]: tokensRefreshMessageSchema,
  [QUEUES.COMMENTS_COLLECT]: commentsCollectMessageSchema,
  [QUEUES.COMMENTS_REPLY]: commentsReplyMessageSchema,
} as const satisfies Record<QueueName, z.ZodType>;

/** Tipo da mensagem de uma fila, inferido pelo nome: `QueueMessage<'midia.processar'>` = `{ mediaAssetId }`. */
export type QueueMessage<Q extends QueueName> = z.infer<(typeof QUEUE_MESSAGE_SCHEMAS)[Q]>;

export type PublishMessage = z.infer<typeof publishMessageSchema>;
export type MediaProcessMessage = z.infer<typeof mediaProcessMessageSchema>;
export type MetricsCollectMessage = z.infer<typeof metricsCollectMessageSchema>;
export type TokensRefreshMessage = z.infer<typeof tokensRefreshMessageSchema>;
export type CommentsCollectMessage = z.infer<typeof commentsCollectMessageSchema>;
export type CommentsReplyMessage = z.infer<typeof commentsReplyMessageSchema>;

/** Valida a mensagem de uma fila (lança ZodError se não corresponder ao schema). */
export function parseQueueMessage<Q extends QueueName>(queue: Q, value: unknown): QueueMessage<Q> {
  return QUEUE_MESSAGE_SCHEMAS[queue].parse(value) as QueueMessage<Q>;
}
