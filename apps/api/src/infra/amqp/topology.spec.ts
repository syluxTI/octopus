import { randomUUID } from 'node:crypto';
import { NETWORKS } from '@octopus/shared';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { parseQueueMessage, QUEUE_MESSAGE_SCHEMAS, type QueueMessage } from './messages.js';
import {
  deadExchange,
  deadQueueName,
  isPublishQueue,
  PUBLISH_QUEUE_BY_NETWORK,
  PUBLISH_QUEUES,
  QUEUE_NAMES,
  queueName,
  QUEUES,
  workExchange,
} from './topology.js';

describe('topologia do RabbitMQ', () => {
  it('declara as nove filas do planejamento', () => {
    expect([...QUEUE_NAMES].sort()).toEqual(
      [
        'comentarios.coletar',
        'comentarios.responder',
        'metricas.coletar',
        'midia.processar',
        'publicar.facebook',
        'publicar.instagram',
        'publicar.tiktok',
        'publicar.youtube',
        'tokens.renovar',
      ].sort(),
    );
    expect(new Set(QUEUE_NAMES).size).toBe(9);
  });

  it('nomes reais levam o prefixo do ambiente; cada fila tem a sua fila morta', () => {
    expect(workExchange('octopus')).toBe('octopus.trabalhos');
    expect(deadExchange('octopus')).toBe('octopus.mortas');
    expect(queueName('octopus', QUEUES.MEDIA_PROCESS)).toBe('octopus.midia.processar');
    expect(deadQueueName('octopus', QUEUES.MEDIA_PROCESS)).toBe('octopus.midia.processar.morta');
    expect(queueName('test-a', QUEUES.PUBLISH_TIKTOK)).toBe('test-a.publicar.tiktok');
    const all = QUEUE_NAMES.flatMap((queue) => [queueName('p', queue), deadQueueName('p', queue)]);
    expect(new Set(all).size).toBe(18);
  });

  it('toda rede tem a sua fila de publicação, sem repetição', () => {
    for (const network of NETWORKS) {
      expect(PUBLISH_QUEUE_BY_NETWORK[network]).toBe(`publicar.${network.toLowerCase()}`);
    }
    expect(new Set(PUBLISH_QUEUES).size).toBe(NETWORKS.length);
    expect(isPublishQueue(QUEUES.PUBLISH_YOUTUBE)).toBe(true);
    expect(isPublishQueue(QUEUES.TOKENS_REFRESH)).toBe(false);
  });
});

describe('mensagens das filas', () => {
  const id = randomUUID();

  it('toda fila tem schema', () => {
    expect(Object.keys(QUEUE_MESSAGE_SCHEMAS).sort()).toEqual([...QUEUE_NAMES].sort());
  });

  it('aceita o formato de cada fila', () => {
    expect(parseQueueMessage(QUEUES.PUBLISH_INSTAGRAM, { targetId: id })).toEqual({ targetId: id });
    expect(parseQueueMessage(QUEUES.MEDIA_PROCESS, { mediaAssetId: id })).toEqual({ mediaAssetId: id });
    expect(parseQueueMessage(QUEUES.METRICS_COLLECT, { kind: 'target', id })).toEqual({ kind: 'target', id });
    expect(parseQueueMessage(QUEUES.METRICS_COLLECT, { kind: 'profile', id })).toEqual({
      kind: 'profile',
      id,
    });
    expect(parseQueueMessage(QUEUES.TOKENS_REFRESH, { socialAccountId: id })).toEqual({
      socialAccountId: id,
    });
  });

  it('recusa campo ausente, id que não é UUID, tipo desconhecido e mensagem de outra fila', () => {
    expect(() => parseQueueMessage(QUEUES.PUBLISH_TIKTOK, {})).toThrow();
    expect(() => parseQueueMessage(QUEUES.PUBLISH_TIKTOK, { targetId: '123' })).toThrow();
    expect(() => parseQueueMessage(QUEUES.METRICS_COLLECT, { kind: 'conta', id })).toThrow();
    expect(() => parseQueueMessage(QUEUES.MEDIA_PROCESS, { targetId: id })).toThrow();
    expect(() => parseQueueMessage(QUEUES.TOKENS_REFRESH, null)).toThrow();
    expect(() => parseQueueMessage(QUEUES.TOKENS_REFRESH, 'texto')).toThrow();
  });

  it('ignora campos desconhecidos (compatível com versões futuras da mensagem)', () => {
    expect(parseQueueMessage(QUEUES.PUBLISH_FACEBOOK, { targetId: id, novo: 1 })).toEqual({ targetId: id });
  });

  it('o tipo da mensagem é inferido pelo nome da fila', () => {
    expectTypeOf<QueueMessage<'publicar.youtube'>>().toEqualTypeOf<{ targetId: string }>();
    expectTypeOf<QueueMessage<'midia.processar'>>().toEqualTypeOf<{ mediaAssetId: string }>();
    expectTypeOf<QueueMessage<'metricas.coletar'>>().toEqualTypeOf<{
      kind: 'target' | 'profile';
      id: string;
    }>();
    expectTypeOf<QueueMessage<'tokens.renovar'>>().toEqualTypeOf<{ socialAccountId: string }>();
  });
});
