import type { Network } from '@octopus/shared';
import type { Channel } from 'amqplib';

/**
 * TOPOLOGIA DO RABBITMQ — único lugar que conhece nomes de exchanges e filas.
 *
 *   exchange `${AMQP_PREFIX}.trabalhos` (direta, durável)
 *     └─ fila `${AMQP_PREFIX}.<fila>` (durável, quorum), ligada pela chave `<fila>`
 *          └─ recusa/mensagem inválida/limite de reentregas -> exchange `${AMQP_PREFIX}.mortas` (direta, durável)
 *               └─ fila `${AMQP_PREFIX}.<fila>.morta` (durável), ligada pela chave `<fila>`
 *
 * Filas de trabalho do tipo QUORUM: além de duráveis, têm limite de reentregas. Uma mensagem que derruba o
 * processo toda vez que é lida (reentregue a cada queda) vai para a fila morta depois de DELIVERY_LIMIT
 * tentativas, em vez de travar o worker para sempre.
 *
 * Novas tentativas COM ESPERA não passam por aqui: são feitas pelo banco (campo `dueAt`) e pelo agendador.
 * Mudou argumentos de uma fila que já existe? O RabbitMQ recusa a redeclaração (406): é preciso apagar a fila
 * antiga (vazia) antes de subir a versão nova.
 */
export const QUEUES = {
  PUBLISH_INSTAGRAM: 'publicar.instagram',
  PUBLISH_FACEBOOK: 'publicar.facebook',
  PUBLISH_TIKTOK: 'publicar.tiktok',
  PUBLISH_YOUTUBE: 'publicar.youtube',
  MEDIA_PROCESS: 'midia.processar',
  METRICS_COLLECT: 'metricas.coletar',
  TOKENS_REFRESH: 'tokens.renovar',
  /** Onda 6: lê os comentários de uma entrega publicada. */
  COMMENTS_COLLECT: 'comentarios.coletar',
  /** Onda 6: publica na rede a resposta APROVADA de um comentário. */
  COMMENTS_REPLY: 'comentarios.responder',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export type PublishQueueName = Extract<QueueName, `publicar.${string}`>;

/** Todas as filas de trabalho, na ordem de declaração. */
export const QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUES);

/** Fila de publicação de cada rede (YouTube e YouTube Shorts são destinos da mesma rede e da mesma fila). */
export const PUBLISH_QUEUE_BY_NETWORK: Readonly<Record<Network, PublishQueueName>> = {
  INSTAGRAM: QUEUES.PUBLISH_INSTAGRAM,
  FACEBOOK: QUEUES.PUBLISH_FACEBOOK,
  TIKTOK: QUEUES.PUBLISH_TIKTOK,
  YOUTUBE: QUEUES.PUBLISH_YOUTUBE,
};

export const PUBLISH_QUEUES: readonly PublishQueueName[] = Object.values(PUBLISH_QUEUE_BY_NETWORK);

export function isPublishQueue(queue: QueueName): queue is PublishQueueName {
  return (PUBLISH_QUEUES as readonly string[]).includes(queue);
}

/** Reentregas (queda do consumidor no meio do processamento) antes de a mensagem ir para a fila morta. */
export const DELIVERY_LIMIT = 10;

/** Exchange de trabalho: `${prefix}.trabalhos`. */
export function workExchange(prefix: string): string {
  return `${prefix}.trabalhos`;
}

/** Exchange das mensagens mortas: `${prefix}.mortas`. */
export function deadExchange(prefix: string): string {
  return `${prefix}.mortas`;
}

/** Nome real da fila no RabbitMQ: `${prefix}.<fila>`. */
export function queueName(prefix: string, queue: QueueName): string {
  return `${prefix}.${queue}`;
}

/** Nome real da fila morta: `${prefix}.<fila>.morta`. */
export function deadQueueName(prefix: string, queue: QueueName): string {
  return `${prefix}.${queue}.morta`;
}

/** Declara as duas exchanges (idempotente). */
export async function assertExchanges(channel: Channel, prefix: string): Promise<void> {
  await channel.assertExchange(workExchange(prefix), 'direct', { durable: true });
  await channel.assertExchange(deadExchange(prefix), 'direct', { durable: true });
}

/** Declara uma fila de trabalho, a sua fila morta e as ligações (idempotente). */
export async function assertQueue(channel: Channel, prefix: string, queue: QueueName): Promise<void> {
  await assertExchanges(channel, prefix);
  await channel.assertQueue(deadQueueName(prefix, queue), { durable: true });
  await channel.bindQueue(deadQueueName(prefix, queue), deadExchange(prefix), queue);
  await channel.assertQueue(queueName(prefix, queue), {
    durable: true,
    deadLetterExchange: deadExchange(prefix),
    deadLetterRoutingKey: queue,
    arguments: { 'x-queue-type': 'quorum', 'x-delivery-limit': DELIVERY_LIMIT },
  });
  await channel.bindQueue(queueName(prefix, queue), workExchange(prefix), queue);
}

/** Declara a topologia inteira (idempotente). Chamada a cada (re)conexão. */
export async function assertTopology(channel: Channel, prefix: string): Promise<void> {
  await assertExchanges(channel, prefix);
  for (const queue of QUEUE_NAMES) await assertQueue(channel, prefix, queue);
}

/**
 * Apaga exchanges e filas de um prefixo. SÓ PARA TESTES (cada arquivo de teste usa um prefixo próprio e o
 * remove ao final) — as mensagens que estiverem nas filas são perdidas.
 */
export async function deleteTopology(channel: Channel, prefix: string): Promise<void> {
  for (const queue of QUEUE_NAMES) {
    await channel.deleteQueue(queueName(prefix, queue));
    await channel.deleteQueue(deadQueueName(prefix, queue));
  }
  await channel.deleteExchange(workExchange(prefix));
  await channel.deleteExchange(deadExchange(prefix));
}
