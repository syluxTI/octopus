import { randomUUID } from 'node:crypto';
import type { RealtimeEvent } from '@octopus/shared';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RealtimeBus } from '../../src/infra/realtime/realtime-bus.js';
import { RedisService } from '../../src/infra/redis/redis.service.js';
import {
  cleanupRedis,
  DEAD_REDIS_URL,
  quietLogs,
  sleep,
  startTcpProxy,
  type TcpProxy,
  TEST_REDIS_URL,
  testConfig,
  uniquePrefix,
  until,
} from './support.js';

quietLogs();
const PREFIX = uniquePrefix('realtime');

function newProcess(prefix: string = PREFIX, url: string = TEST_REDIS_URL) {
  const redis = new RedisService(testConfig({ REDIS_PREFIX: prefix, REDIS_URL: url }));
  return { redis, bus: new RealtimeBus(redis) };
}

function mediaEvent(workspaceId: string): RealtimeEvent {
  return { type: 'media.updated', workspaceId, at: new Date().toISOString(), mediaAssetId: randomUUID() };
}

/** Conexões de assinatura (pub/sub) abertas com o prefixo, vistas pelo próprio Redis. */
async function subscriberConnections(prefix: string): Promise<number> {
  const admin = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
  try {
    const list = (await admin.client('LIST')) as string;
    return list.split('\n').filter((line) => line.includes(`name=${prefix}-sub`)).length;
  } finally {
    admin.disconnect();
  }
}

describe('RealtimeBus (integração com o Redis local)', () => {
  const api = newProcess();
  const api2 = newProcess();
  const worker = newProcess();

  beforeAll(async () => {
    for (const process of [api, api2, worker]) expect(await process.redis.waitUntilReady(3_000)).toBe(true);
  });
  afterAll(async () => {
    for (const process of [api, api2, worker]) await process.redis.onModuleDestroy();
    await cleanupRedis(PREFIX);
  });

  it('o worker publica e TODAS as instâncias da API repassam aos seus ouvintes; o worker não assina nada', async () => {
    const onApi: RealtimeEvent[] = [];
    const onApi2: RealtimeEvent[] = [];
    api.bus.subscribe((event) => onApi.push(event));
    api2.bus.subscribe((event) => onApi2.push(event));
    await api.bus.whenSubscribed();
    await api2.bus.whenSubscribed();

    const event: RealtimeEvent = {
      type: 'target.updated',
      workspaceId: randomUUID(),
      at: new Date().toISOString(),
      publicationId: randomUUID(),
      targetId: randomUUID(),
      profileId: randomUUID(),
      destination: 'INSTAGRAM_REELS',
      status: 'PUBLISHED',
    };
    expect(await worker.bus.publish(event)).toBe(true);

    await until(() => onApi.length === 1 && onApi2.length === 1, 3_000, 'evento nas duas instâncias');
    expect(onApi[0]).toEqual(event);
    expect(onApi2[0]).toEqual(event);
    // Uma conexão de assinatura por processo que assinou; quem só publica não abre nenhuma.
    expect(await subscriberConnections(PREFIX)).toBe(2);
  });

  it('vários ouvintes locais compartilham a mesma assinatura Redis; cancelar um não afeta os outros', async () => {
    const process = newProcess();
    await process.redis.waitUntilReady(3_000);
    const before = await subscriberConnections(PREFIX);
    const first: RealtimeEvent[] = [];
    const second: RealtimeEvent[] = [];
    const offFirst = process.bus.subscribe((event) => first.push(event));
    process.bus.subscribe((event) => second.push(event));
    process.bus.subscribe(() => {
      throw new Error('ouvinte com defeito');
    });
    await process.bus.whenSubscribed();
    expect(process.bus.listenerCount).toBe(3);
    expect(await subscriberConnections(PREFIX)).toBe(before + 1);

    await worker.bus.publish(mediaEvent(randomUUID()));
    await until(() => first.length === 1 && second.length === 1, 3_000, 'evento nos dois ouvintes');

    offFirst();
    offFirst(); // idempotente
    expect(process.bus.listenerCount).toBe(2);
    await worker.bus.publish(mediaEvent(randomUUID()));
    await until(() => second.length === 2, 3_000, 'segundo evento');
    expect(first).toHaveLength(1);
    await process.redis.onModuleDestroy();
  });

  it('evento inválido não é publicado e mensagem estranha no canal é ignorada', async () => {
    const received: RealtimeEvent[] = [];
    const off = api.bus.subscribe((event) => received.push(event));
    await api.bus.whenSubscribed();

    const invalid = { type: 'media.updated', workspaceId: 'nao-e-uuid', at: 'ontem', mediaAssetId: '1' };
    expect(await worker.bus.publish(invalid as RealtimeEvent)).toBe(false);
    expect(await worker.bus.publish({ type: 'tipo.inexistente' } as unknown as RealtimeEvent)).toBe(false);
    // Alguém escreve lixo direto no canal.
    await worker.redis.publish('realtime', 'isto não é json');
    await worker.redis.publish('realtime', JSON.stringify({ type: 'media.updated' }));

    const valid = mediaEvent(randomUUID());
    expect(await worker.bus.publish(valid)).toBe(true);
    await until(() => received.length >= 1, 3_000, 'evento válido');
    await sleep(100);
    expect(received).toEqual([valid]);
    off();
  });

  it('campos fora do contrato não vazam para os ouvintes', async () => {
    const received: RealtimeEvent[] = [];
    const off = api.bus.subscribe((event) => received.push(event));
    const base = mediaEvent(randomUUID());
    await worker.bus.publish({ ...base, tokenSecreto: 'abc' } as unknown as RealtimeEvent);
    await until(() => received.length === 1, 3_000, 'evento');
    expect(received[0]).toEqual(base);
    off();
  });

  it('prefixos diferentes não se enxergam (ambientes e testes isolados)', async () => {
    const other = newProcess(`${PREFIX}-outro`);
    await other.redis.waitUntilReady(3_000);
    const here: RealtimeEvent[] = [];
    const there: RealtimeEvent[] = [];
    const off = api.bus.subscribe((event) => here.push(event));
    other.bus.subscribe((event) => there.push(event));
    await other.bus.whenSubscribed();

    await other.bus.publish(mediaEvent(randomUUID()));
    await until(() => there.length === 1, 3_000, 'evento no outro prefixo');
    await sleep(100);
    expect(here).toEqual([]);
    off();
    await other.redis.onModuleDestroy();
  });
});

describe('RealtimeBus: Redis fora do ar e volta', () => {
  let proxy: TcpProxy;
  afterAll(async () => {
    await proxy?.close();
  });

  it('com o Redis fora do ar, publish devolve false e subscribe não lança', async () => {
    const down = newProcess(PREFIX, DEAD_REDIS_URL);
    await down.redis.waitUntilReady(200);
    expect(await down.bus.publish(mediaEvent(randomUUID()))).toBe(false);
    const off = down.bus.subscribe(() => undefined);
    expect(down.bus.listenerCount).toBe(1);
    off();
    await down.redis.onModuleDestroy();
  });

  it('depois de uma queda a assinatura é refeita sozinha e os eventos voltam a chegar', async () => {
    const target = new URL(TEST_REDIS_URL);
    proxy = await startTcpProxy(target.hostname, Number(target.port));
    const viaProxy = newProcess(PREFIX, `redis://127.0.0.1:${proxy.port}`);
    const direct = newProcess();
    await viaProxy.redis.waitUntilReady(3_000);
    await direct.redis.waitUntilReady(3_000);

    const received: RealtimeEvent[] = [];
    viaProxy.bus.subscribe((event) => received.push(event));
    await viaProxy.bus.whenSubscribed();
    await direct.bus.publish(mediaEvent(randomUUID()));
    await until(() => received.length === 1, 3_000, 'evento antes da queda');

    await proxy.down();
    await until(() => viaProxy.redis.client.status !== 'ready', 3_000, 'queda percebida');
    expect(await viaProxy.redis.ping(300)).toBe(false);
    expect(await viaProxy.bus.publish(mediaEvent(randomUUID()))).toBe(false);

    await proxy.up();
    expect(await viaProxy.redis.waitUntilReady(10_000)).toBe(true);
    expect(await viaProxy.redis.ping()).toBe(true);
    // A assinatura volta junto com a conexão: publica até o evento chegar.
    await until(
      async () => {
        await direct.bus.publish(mediaEvent(randomUUID()));
        await sleep(50);
        return received.length >= 2;
      },
      10_000,
      'evento depois da volta',
    );
    expect(await viaProxy.bus.publish(mediaEvent(randomUUID()))).toBe(true);

    await viaProxy.redis.onModuleDestroy();
    await direct.redis.onModuleDestroy();
  });
});
