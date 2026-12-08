import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CacheService } from '../../src/infra/redis/cache.service.js';
import { EphemeralStore } from '../../src/infra/redis/ephemeral-store.js';
import { LockService } from '../../src/infra/redis/lock.service.js';
import { RateCounterService } from '../../src/infra/redis/rate-counter.service.js';
import { RedisService } from '../../src/infra/redis/redis.service.js';
import {
  cleanupRedis,
  DEAD_REDIS_URL,
  quietLogs,
  redisKeys,
  sleep,
  testConfig,
  uniquePrefix,
  until,
} from './support.js';

quietLogs();
const PREFIX = uniquePrefix('redis');

/** Cada "processo" tem a sua própria conexão com o Redis (como API e worker em serviços separados). */
function newProcess(prefix: string = PREFIX) {
  const redis = new RedisService(testConfig({ REDIS_PREFIX: prefix }));
  return {
    redis,
    cache: new CacheService(redis),
    locks: new LockService(redis),
    rates: new RateCounterService(redis),
    ephemeral: new EphemeralStore(redis),
  };
}

describe('Redis (integração com o Redis local)', () => {
  const a = newProcess();
  const b = newProcess();

  beforeAll(async () => {
    expect(await a.redis.waitUntilReady(3_000)).toBe(true);
    expect(await b.redis.waitUntilReady(3_000)).toBe(true);
    expect(await a.redis.ping()).toBe(true);
  });
  afterAll(async () => {
    await a.redis.onModuleDestroy();
    await b.redis.onModuleDestroy();
    await cleanupRedis(PREFIX);
    expect(await redisKeys(PREFIX)).toEqual([]);
  });

  describe('RedisService', () => {
    it('responde ao ping e prefixa chaves e canais', () => {
      expect(a.redis.prefix).toBe(PREFIX);
      expect(a.redis.key('cache', 'x')).toBe(`${PREFIX}:cache:x`);
      expect(a.redis.channel('realtime')).toBe(`${PREFIX}:realtime`);
    });

    it('pub/sub entre processos pela conexão de assinatura, isolado por prefixo', async () => {
      const outro = newProcess(`${PREFIX}-outro`);
      await outro.redis.waitUntilReady(3_000);
      const received: string[] = [];
      const alheio: string[] = [];
      const unsubscribe = await a.redis.subscribe('avisos', (message) => received.push(message));
      await outro.redis.subscribe('avisos', (message) => alheio.push(message));

      expect(await b.redis.publish('avisos', 'um')).toBe(1);
      await until(() => received.length === 1);
      expect(received).toEqual(['um']);
      expect(alheio).toEqual([]); // mesmo nome de canal, outro prefixo

      unsubscribe();
      await until(async () => (await b.redis.publish('avisos', 'dois')) === 0);
      expect(received).toEqual(['um']);
      await outro.redis.onModuleDestroy();
    });

    it('vários ouvintes no mesmo canal usam uma única assinatura; erro de um não afeta os outros', async () => {
      const first: string[] = [];
      const second: string[] = [];
      const off1 = await a.redis.subscribe('multi', () => {
        throw new Error('ouvinte com defeito');
      });
      const off2 = await a.redis.subscribe('multi', (message) => first.push(message));
      const off3 = await a.redis.subscribe('multi', (message) => second.push(message));
      expect(await b.redis.publish('multi', 'x')).toBe(1); // uma conexão assinante, não três
      await until(() => first.length === 1 && second.length === 1);
      off1();
      off2();
      await b.redis.publish('multi', 'y');
      await until(() => second.length === 2);
      expect(first).toEqual(['x']);
      off3();
    });
  });

  describe('CacheService', () => {
    it('guarda e lê JSON com prazo; ausente = null', async () => {
      expect(await a.cache.getJson('painel:1')).toBeNull();
      await a.cache.setJson('painel:1', { total: 3, itens: ['a', 'b'] }, 60);
      expect(await b.cache.getJson<{ total: number }>('painel:1')).toEqual({ total: 3, itens: ['a', 'b'] });
      const ttl = await a.redis.client.ttl(`${PREFIX}:cache:painel:1`);
      expect(ttl).toBeGreaterThan(50);
      expect(ttl).toBeLessThanOrEqual(60);
    });

    it('o valor vence sozinho', async () => {
      await a.cache.setJson('curto', 'x', 1);
      expect(await a.cache.getJson('curto')).toBe('x');
      await sleep(1_150);
      expect(await a.cache.getJson('curto')).toBeNull();
    });

    it('del apaga uma ou várias chaves', async () => {
      await a.cache.setJson('d:1', 1, 60);
      await a.cache.setJson('d:2', 2, 60);
      await a.cache.setJson('d:3', 3, 60);
      await a.cache.del('d:1', 'd:2', 'd:inexistente');
      expect(await a.cache.getJson('d:1')).toBeNull();
      expect(await a.cache.getJson('d:2')).toBeNull();
      expect(await a.cache.getJson('d:3')).toBe(3);
      await a.cache.del();
    });

    it('wrap chama o loader só quando não há cache e não guarda null', async () => {
      let calls = 0;
      const loader = (): Promise<{ n: number }> => Promise.resolve({ n: (calls += 1) });
      expect(await a.cache.wrap('w:1', 60, loader)).toEqual({ n: 1 });
      expect(await a.cache.wrap('w:1', 60, loader)).toEqual({ n: 1 });
      expect(await b.cache.wrap('w:1', 60, loader)).toEqual({ n: 1 });
      expect(calls).toBe(1);

      let nullCalls = 0;
      const nullLoader = (): Promise<null> => {
        nullCalls += 1;
        return Promise.resolve(null);
      };
      expect(await a.cache.wrap('w:nulo', 60, nullLoader)).toBeNull();
      expect(await a.cache.wrap('w:nulo', 60, nullLoader)).toBeNull();
      expect(nullCalls).toBe(2);

      await expect(a.cache.wrap('w:erro', 60, () => Promise.reject(new Error('falhou')))).rejects.toThrow(
        'falhou',
      );
      expect(await a.cache.getJson('w:erro')).toBeNull();
    });

    it('valores falsos (0, false, "") são guardados e devolvidos pelo wrap', async () => {
      let calls = 0;
      const zero = (): Promise<number> => {
        calls += 1;
        return Promise.resolve(0);
      };
      expect(await a.cache.wrap('w:zero', 60, zero)).toBe(0);
      expect(await a.cache.wrap('w:zero', 60, zero)).toBe(0);
      expect(calls).toBe(1);
    });

    it('invalidatePrefix apaga só as chaves do prefixo, com SCAN, inclusive muitas', async () => {
      for (let index = 0; index < 600; index += 1) {
        await a.redis.client.set(`${PREFIX}:cache:dash:ws1:${index}`, '1', 'EX', 120);
      }
      await a.cache.setJson('dash:ws2:resumo', 1, 120);
      await a.cache.setJson('dashboard-outro', 1, 120);
      // Curingas no prefixo são tratados como texto, não como padrão.
      await a.cache.setJson('lit*:a', 1, 120);
      await a.cache.setJson('litX:a', 1, 120);

      expect(await a.cache.invalidatePrefix('dash:ws1:')).toBe(600);
      expect(await a.cache.getJson('dash:ws1:0')).toBeNull();
      expect(await a.cache.getJson('dash:ws2:resumo')).toBe(1);
      expect(await a.cache.getJson('dashboard-outro')).toBe(1);

      expect(await a.cache.invalidatePrefix('lit*')).toBe(1);
      expect(await a.cache.getJson('litX:a')).toBe(1);
      await expect(a.cache.invalidatePrefix('')).rejects.toThrow();
    });

    it('conteúdo ilegível na chave conta como ausente', async () => {
      await a.redis.client.set(`${PREFIX}:cache:quebrado`, '{nao-e-json', 'EX', 60);
      expect(await a.cache.getJson('quebrado')).toBeNull();
      expect(await a.cache.wrap('quebrado', 60, () => Promise.resolve('novo'))).toBe('novo');
      expect(await a.cache.getJson('quebrado')).toBe('novo');
    });
  });

  describe('LockService', () => {
    it('trava exclusiva entre dois processos; só o dono libera', async () => {
      const token = await a.locks.acquire('conta:1', 5_000);
      expect(token).toEqual(expect.any(String));
      expect(await b.locks.acquire('conta:1', 5_000)).toBeNull();
      expect(await a.locks.acquire('conta:1', 5_000)).toBeNull(); // nem o próprio processo pega duas vezes
      expect(await b.locks.acquire('conta:2', 5_000)).not.toBeNull(); // outro nome é outra trava

      expect(await b.locks.release('conta:1', 'token-de-outro')).toBe(false);
      expect(await b.locks.acquire('conta:1', 5_000)).toBeNull();

      expect(await a.locks.release('conta:1', token as string)).toBe(true);
      expect(await a.locks.release('conta:1', token as string)).toBe(false);
      const second = await b.locks.acquire('conta:1', 5_000);
      expect(second).not.toBeNull();
      expect(second).not.toBe(token);
    });

    it('a trava vence sozinha e o dono antigo não libera a do novo dono', async () => {
      const old = (await a.locks.acquire('vence', 150)) as string;
      await sleep(250);
      const fresh = (await b.locks.acquire('vence', 5_000)) as string;
      expect(fresh).not.toBeNull();
      expect(await a.locks.release('vence', old)).toBe(false);
      expect(await a.locks.acquire('vence', 5_000)).toBeNull(); // continua com o novo dono
      expect(await b.locks.release('vence', fresh)).toBe(true);
    });

    it('extend renova o prazo só para o dono', async () => {
      const token = (await a.locks.acquire('renova', 200)) as string;
      expect(await b.locks.extend('renova', 'token-de-outro', 5_000)).toBe(false);
      expect(await a.locks.extend('renova', token, 5_000)).toBe(true);
      await sleep(300);
      expect(await b.locks.acquire('renova', 1_000)).toBeNull(); // ainda travada graças à renovação
      await a.locks.release('renova', token);
      expect(await a.locks.extend('renova', token, 5_000)).toBe(false);
    });

    it('withLock: entre dois processos concorrentes só um executa; o outro recebe undefined', async () => {
      let running = 0;
      let maxRunning = 0;
      let executions = 0;
      const critical = async (): Promise<string> => {
        running += 1;
        executions += 1;
        maxRunning = Math.max(maxRunning, running);
        await sleep(150);
        running -= 1;
        return 'feito';
      };
      const results = await Promise.all([
        a.locks.withLock('critico', 5_000, critical),
        b.locks.withLock('critico', 5_000, critical),
        a.locks.withLock('critico', 5_000, critical),
      ]);
      expect(results.filter((result) => result === 'feito')).toHaveLength(1);
      expect(results.filter((result) => result === undefined)).toHaveLength(2);
      expect(executions).toBe(1);
      expect(maxRunning).toBe(1);
      // Liberada ao final: a próxima chamada executa.
      expect(await b.locks.withLock('critico', 5_000, () => Promise.resolve(42))).toBe(42);
    });

    it('withLock libera a trava mesmo quando a função lança', async () => {
      await expect(
        a.locks.withLock('erro', 5_000, () => Promise.reject(new Error('quebrou'))),
      ).rejects.toThrow('quebrou');
      expect(await b.locks.acquire('erro', 1_000)).not.toBeNull();
    });

    it('withLock com autoExtend mantém a trava enquanto a função roda além do prazo', async () => {
      // Prazos folgados: com a suíte inteira em paralelo o laço de eventos atrasa, e uma renovação que
      // chegasse depois do prazo faria o teste falhar sem haver defeito.
      const work = a.locks.withLock(
        'longo',
        1_000,
        async () => {
          await sleep(2_200);
          return 'ok';
        },
        { autoExtend: true },
      );
      await sleep(1_500); // o prazo original (1 s) já teria vencido
      expect(await b.locks.acquire('longo', 1_000)).toBeNull();
      expect(await work).toBe('ok');
      expect(await b.locks.acquire('longo', 1_000)).not.toBeNull();
    });

    it('sem autoExtend a trava vence no prazo, mesmo com a função ainda rodando', async () => {
      const work = a.locks.withLock('curto', 150, async () => {
        await sleep(450);
        return 'ok';
      });
      await sleep(300);
      const other = await b.locks.acquire('curto', 5_000);
      expect(other).not.toBeNull();
      expect(await work).toBe('ok');
      // O primeiro terminou depois, mas não apagou a trava do segundo.
      expect(await a.locks.acquire('curto', 1_000)).toBeNull();
    });
  });

  describe('RateCounterService (janela deslizante)', () => {
    it('conta até o limite, recusa o excedente e informa restante e liberação', async () => {
      const before = Date.now();
      const first = await a.rates.hit('ig:perfil-1', 3, 60);
      expect(first).toMatchObject({ allowed: true, remaining: 2 });
      expect(await b.rates.hit('ig:perfil-1', 3, 60)).toMatchObject({ allowed: true, remaining: 1 });
      expect(await a.rates.hit('ig:perfil-1', 3, 60)).toMatchObject({ allowed: true, remaining: 0 });

      const denied = await b.rates.hit('ig:perfil-1', 3, 60);
      expect(denied).toMatchObject({ allowed: false, remaining: 0 });
      // A vaga reabre quando a PRIMEIRA chamada completa 60 s (tolerância para o relógio do Redis).
      expect(denied.resetAt.getTime()).toBeGreaterThan(before + 60_000 - 2_000);
      expect(denied.resetAt.getTime()).toBeLessThan(Date.now() + 60_000 + 2_000);
      expect(denied.resetAt.getTime()).toBe(first.resetAt.getTime());

      // Outra chave não é afetada.
      expect(await a.rates.hit('ig:perfil-2', 3, 60)).toMatchObject({ allowed: true, remaining: 2 });
    });

    it('chamadas recusadas não são contadas e peek não consome', async () => {
      await a.rates.hit('tt:1', 1, 60);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await a.rates.hit('tt:1', 1, 60)).allowed).toBe(false);
      }
      expect(await a.redis.client.zcard(`${PREFIX}:rate:tt:1`)).toBe(1);

      expect(await a.rates.peek('tt:2', 2, 60)).toMatchObject({ allowed: true, remaining: 2 });
      expect(await a.rates.peek('tt:2', 2, 60)).toMatchObject({ allowed: true, remaining: 2 });
      await a.rates.hit('tt:2', 2, 60);
      await a.rates.hit('tt:2', 2, 60);
      expect(await a.rates.peek('tt:2', 2, 60)).toMatchObject({ allowed: false, remaining: 0 });
      expect(await a.redis.client.exists(`${PREFIX}:rate:tt:vazio`)).toBe(0);
    });

    it('a janela desliza: a vaga reabre quando a chamada mais antiga sai da janela', async () => {
      const first = await a.rates.hit('yt:1', 2, 1);
      await sleep(500);
      await a.rates.hit('yt:1', 2, 1);
      const denied = await a.rates.hit('yt:1', 2, 1);
      expect(denied.allowed).toBe(false);
      expect(denied.resetAt.getTime()).toBe(first.resetAt.getTime());

      await sleep(Math.max(0, denied.resetAt.getTime() - Date.now()) + 60);
      // Só a primeira saiu: cabe uma, não duas.
      expect(await a.rates.hit('yt:1', 2, 1)).toMatchObject({ allowed: true, remaining: 0 });
      expect((await a.rates.hit('yt:1', 2, 1)).allowed).toBe(false);
    });

    it('concorrência entre processos nunca ultrapassa o limite', async () => {
      const results = await Promise.all(
        Array.from({ length: 40 }, (_, index) => (index % 2 ? a : b).rates.hit('fb:corrida', 10, 60)),
      );
      expect(results.filter((result) => result.allowed)).toHaveLength(10);
    });

    it('a chave vence sozinha depois da janela e reset zera o contador', async () => {
      await a.rates.hit('some', 5, 1);
      const ttl = await a.redis.client.pttl(`${PREFIX}:rate:some`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(1_000);

      await a.rates.hit('zera', 1, 60);
      expect((await a.rates.hit('zera', 1, 60)).allowed).toBe(false);
      await a.rates.reset('zera');
      expect((await a.rates.hit('zera', 1, 60)).allowed).toBe(true);
    });

    it('recusa limite e janela inválidos', async () => {
      await expect(a.rates.hit('x', 0, 60)).rejects.toThrow();
      await expect(a.rates.hit('x', 1.5, 60)).rejects.toThrow();
      await expect(a.rates.hit('x', 1, 0)).rejects.toThrow();
    });
  });

  describe('EphemeralStore', () => {
    it('put e take: o valor sai uma única vez', async () => {
      await a.ephemeral.put('oauth:state-1', { network: 'TIKTOK', workspaceId: 'w1' }, 60);
      expect(await b.ephemeral.take('oauth:state-1')).toEqual({ network: 'TIKTOK', workspaceId: 'w1' });
      expect(await b.ephemeral.take('oauth:state-1')).toBeNull();
      expect(await a.ephemeral.take('nunca-existiu')).toBeNull();
    });

    it('take é atômico: de muitas retiradas simultâneas em dois processos, só uma recebe o valor', async () => {
      for (let round = 0; round < 5; round += 1) {
        await a.ephemeral.put(`corrida:${round}`, { round }, 60);
        const results = await Promise.all(
          Array.from({ length: 30 }, (_, index) => (index % 2 ? a : b).ephemeral.take(`corrida:${round}`)),
        );
        expect(results.filter((result) => result !== null)).toEqual([{ round }]);
      }
    });

    it('o valor vence sozinho e put substitui o anterior', async () => {
      await a.ephemeral.put('vence', 'x', 1);
      await sleep(1_150);
      expect(await a.ephemeral.take('vence')).toBeNull();

      await a.ephemeral.put('troca', 'primeiro', 60);
      await a.ephemeral.put('troca', 'segundo', 60);
      expect(await a.ephemeral.take('troca')).toBe('segundo');
      await expect(a.ephemeral.put('ttl', 'x', 0)).rejects.toThrow();
    });
  });

  it('todas as chaves criadas ficam sob o prefixo e no espaço do seu serviço', async () => {
    await a.cache.setJson('auditoria', 1, 60);
    await a.locks.acquire('auditoria', 60_000);
    await a.rates.hit('auditoria', 5, 60);
    await a.ephemeral.put('auditoria', 1, 60);
    const keys = await redisKeys(PREFIX);
    expect(keys).toEqual(
      expect.arrayContaining([
        `${PREFIX}:cache:auditoria`,
        `${PREFIX}:lock:auditoria`,
        `${PREFIX}:rate:auditoria`,
        `${PREFIX}:tmp:auditoria`,
      ]),
    );
    expect(keys.every((key) => /^[^:]+:(cache|lock|rate|tmp):/.test(key))).toBe(true);
  });
});

describe('Redis fora do ar (tolerância)', () => {
  const down = new RedisService(testConfig({ REDIS_URL: DEAD_REDIS_URL, REDIS_PREFIX: PREFIX }));
  const cache = new CacheService(down);
  const locks = new LockService(down);

  afterAll(async () => {
    await down.onModuleDestroy();
  });

  it('o serviço é criado sem lançar, a espera inicial desiste no prazo e o ping responde false', async () => {
    const started = Date.now();
    expect(await down.waitUntilReady(300)).toBe(false);
    expect(await down.ping(500)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('o cache vira "sem cache" na hora: leitura null, gravação ignorada e wrap usa o loader', async () => {
    const started = Date.now();
    expect(await cache.getJson('x')).toBeNull();
    await expect(cache.setJson('x', 1, 60)).resolves.toBeUndefined();
    await expect(cache.del('x')).resolves.toBeUndefined();
    expect(await cache.invalidatePrefix('x')).toBe(0);
    expect(await cache.wrap('x', 60, () => Promise.resolve('do banco'))).toBe('do banco');
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('trava, contador e guarda-volumes falham com erro na hora (não fingem que funcionou)', async () => {
    const started = Date.now();
    await expect(locks.acquire('x', 1_000)).rejects.toThrow();
    await expect(locks.withLock('x', 1_000, () => Promise.resolve(1))).rejects.toThrow();
    await expect(new RateCounterService(down).hit('x', 1, 60)).rejects.toThrow();
    await expect(new EphemeralStore(down).take('x')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('encerra sem ficar pendurado', async () => {
    const started = Date.now();
    await down.onModuleDestroy();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
