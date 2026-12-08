import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppConfig, AppConfigModule } from '../../src/config/app-config.js';
import { AmqpService } from '../../src/infra/amqp/amqp.service.js';
import { QUEUES } from '../../src/infra/amqp/topology.js';
import { InfraModule } from '../../src/infra/infra.module.js';
import { PrismaModule } from '../../src/infra/prisma/prisma.module.js';
import { LockService } from '../../src/infra/redis/lock.service.js';
import { RedisService } from '../../src/infra/redis/redis.service.js';
import { ConsumerRegistry } from '../../src/worker/consumer-registry.js';
import { SchedulerService } from '../../src/worker/scheduler.service.js';
import { WorkerHealthServer } from '../../src/worker/worker-health.server.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import {
  cleanupAmqp,
  cleanupRedis,
  DEAD_REDIS_URL,
  type EnvOverrides,
  inspectQueue,
  quietLogs,
  sleep,
  testConfig,
  uniquePrefix,
  until,
} from './support.js';

quietLogs();
const PREFIX = uniquePrefix('worker');

type Role = 'api' | 'worker' | 'all';

describe('SchedulerService (trava no Redis local)', () => {
  const processes: { redis: RedisService; scheduler: SchedulerService }[] = [];

  /** Um "processo": conexão própria com o Redis e o seu agendador. */
  async function newProcess(role: Role, overrides: EnvOverrides = {}) {
    const config = testConfig({ PROCESS_ROLE: role, REDIS_PREFIX: PREFIX, ...overrides });
    const redis = new RedisService(config);
    await redis.waitUntilReady(overrides.REDIS_URL ? 200 : 3_000);
    const scheduler = new SchedulerService(config, new LockService(redis));
    const item = { redis, scheduler };
    processes.push(item);
    return item;
  }

  afterEach(async () => {
    for (const { scheduler, redis } of processes.splice(0)) {
      await scheduler.onModuleDestroy();
      await redis.onModuleDestroy();
    }
  });
  afterAll(async () => {
    await cleanupRedis(PREFIX);
  });

  it('com runsWorker = false (papel api) o job é registrado, mas nunca roda', async () => {
    const { scheduler } = await newProcess('api');
    let runs = 0;
    scheduler.registerJob({
      name: 'nao-roda',
      intervalSeconds: 0.05,
      run: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    scheduler.onApplicationBootstrap();
    await sleep(400);
    expect(runs).toBe(0);
    expect(scheduler.jobNames).toEqual(['nao-roda']);
  });

  it.each(['worker', 'all'] as const)(
    'papel %s: roda logo após a subida e depois a cada intervalo',
    async (role) => {
      const { scheduler } = await newProcess(role);
      const times: number[] = [];
      const startedAt = Date.now();
      scheduler.registerJob({
        name: `periodico-${role}`,
        intervalSeconds: 0.2,
        run: () => {
          times.push(Date.now() - startedAt);
          return Promise.resolve();
        },
      });
      expect(times).toHaveLength(0); // antes do bootstrap nada roda
      scheduler.onApplicationBootstrap();
      await until(() => times.length >= 4, 3_000, 'quatro execuções');
      expect(times[0]).toBeLessThan(150); // primeira execução sem esperar um intervalo inteiro
      const gaps = times.slice(1).map((time, index) => time - (times[index] as number));
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(150);
    },
  );

  it('nunca sobrepõe execuções do mesmo job, mesmo quando a execução demora mais que o intervalo', async () => {
    const { scheduler } = await newProcess('worker');
    let running = 0;
    let maxRunning = 0;
    let runs = 0;
    scheduler.registerJob({
      name: 'lento',
      intervalSeconds: 0.05,
      run: async () => {
        running += 1;
        runs += 1;
        maxRunning = Math.max(maxRunning, running);
        await sleep(220);
        running -= 1;
      },
    });
    scheduler.onApplicationBootstrap();
    await sleep(1_000);
    expect(maxRunning).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(3);
    expect(runs).toBeLessThanOrEqual(5); // ~1 a cada 220 ms, não 1 a cada 50 ms
  });

  it('duas instâncias: uma por vez e UMA execução por intervalo no total', async () => {
    const a = await newProcess('worker');
    const b = await newProcess('worker');
    let running = 0;
    let maxRunning = 0;
    const runs: string[] = [];
    const job = (who: string) => ({
      name: 'compartilhado',
      intervalSeconds: 0.4,
      run: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        runs.push(who);
        await sleep(120);
        running -= 1;
      },
    });
    a.scheduler.registerJob(job('a'));
    b.scheduler.registerJob(job('b'));
    a.scheduler.onApplicationBootstrap();
    await sleep(130); // as instâncias não sobem no mesmo instante
    b.scheduler.onApplicationBootstrap();

    await sleep(1_900);
    expect(maxRunning).toBe(1);
    // Em ~2 s com intervalo de 0,4 s cabem 5 ou 6 execuções; com duas instâncias sem coordenação seriam ~10.
    expect(runs.length).toBeGreaterThanOrEqual(4);
    expect(runs.length).toBeLessThanOrEqual(6);
  });

  it('se a instância que roda o job cai, a outra assume depois que a trava vence', async () => {
    const a = await newProcess('worker');
    const b = await newProcess('worker');
    const runs: string[] = [];
    const job = (who: string) => ({
      name: 'failover',
      intervalSeconds: 0.2,
      lockTtlSeconds: 0.5,
      run: () => {
        runs.push(who);
        return Promise.resolve();
      },
    });
    a.scheduler.registerJob(job('a'));
    b.scheduler.registerJob(job('b'));
    a.scheduler.onApplicationBootstrap();
    await until(() => runs.length >= 1, 2_000, 'primeira execução de a');
    b.scheduler.onApplicationBootstrap();
    await sleep(500);
    expect(new Set(runs)).toEqual(new Set(['a'])); // "a" segura o intervalo; "b" só observa

    await a.scheduler.onModuleDestroy(); // "a" sai de cena
    await until(() => runs.includes('b'), 3_000, 'b assume');
  });

  it('execução mais longa que o prazo da trava: a trava é renovada e a outra instância não entra', async () => {
    const a = await newProcess('worker');
    const b = await newProcess('worker');
    let running = 0;
    let maxRunning = 0;
    let finished = 0;
    const job = {
      name: 'renova',
      intervalSeconds: 0.1,
      lockTtlSeconds: 0.3,
      run: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await sleep(1_000); // mais de 3x o prazo da trava
        running -= 1;
        finished += 1;
      },
    };
    a.scheduler.registerJob(job);
    b.scheduler.registerJob(job);
    a.scheduler.onApplicationBootstrap();
    b.scheduler.onApplicationBootstrap();
    await until(() => finished >= 2, 5_000, 'duas execuções longas');
    expect(maxRunning).toBe(1);
  });

  it('erro no job é registrado e não derruba nada: o próximo tique roda de novo', async () => {
    const { scheduler } = await newProcess('worker');
    let runs = 0;
    scheduler.registerJob({
      name: 'instavel',
      intervalSeconds: 0.1,
      run: () => {
        runs += 1;
        if (runs === 1) throw new Error('erro síncrono');
        if (runs === 2) return Promise.reject(new Error('erro assíncrono'));
        return Promise.resolve();
      },
    });
    scheduler.onApplicationBootstrap();
    await until(() => runs >= 4, 3_000, 'execuções depois dos erros');
  });

  it('no encerramento para de agendar e espera a execução em andamento', async () => {
    const { scheduler } = await newProcess('worker');
    let started = 0;
    let finished = 0;
    scheduler.registerJob({
      name: 'encerra',
      intervalSeconds: 0.05,
      run: async () => {
        started += 1;
        await sleep(300);
        finished += 1;
      },
    });
    scheduler.onApplicationBootstrap();
    await until(() => started === 1, 2_000, 'execução iniciada');
    await scheduler.onModuleDestroy();
    expect(finished).toBe(1);
    await sleep(300);
    expect(started).toBe(1);
  });

  it('stop() do job para só aquele job; registrar depois do bootstrap começa na hora', async () => {
    const { scheduler } = await newProcess('worker');
    scheduler.onApplicationBootstrap();
    const counts = { um: 0, dois: 0 };
    const um = scheduler.registerJob({
      name: 'um',
      intervalSeconds: 0.05,
      run: () => {
        counts.um += 1;
        return Promise.resolve();
      },
    });
    scheduler.registerJob({
      name: 'dois',
      intervalSeconds: 0.05,
      run: () => {
        counts.dois += 1;
        return Promise.resolve();
      },
    });
    await until(() => counts.um >= 2 && counts.dois >= 2, 2_000, 'os dois rodando');
    await um.stop();
    const frozen = counts.um;
    const before = counts.dois;
    await until(() => counts.dois >= before + 3, 2_000, 'o outro continua');
    expect(counts.um).toBe(frozen);
    expect(scheduler.jobNames).toEqual(['dois']);
  });

  it('recusa nome repetido, nome inválido e intervalo inválido', async () => {
    const { scheduler } = await newProcess('worker');
    const run = (): Promise<void> => Promise.resolve();
    scheduler.registerJob({ name: 'unico', intervalSeconds: 60, run });
    expect(() => scheduler.registerJob({ name: 'unico', intervalSeconds: 60, run })).toThrow();
    expect(() => scheduler.registerJob({ name: 'Com Espaço', intervalSeconds: 60, run })).toThrow();
    expect(() => scheduler.registerJob({ name: 'zero', intervalSeconds: 0, run })).toThrow();
    expect(() =>
      scheduler.registerJob({ name: 'ttl', intervalSeconds: 1, lockTtlSeconds: -1, run }),
    ).toThrow();
  });

  it('sem Redis não há trava: o job não roda e o processo segue de pé', async () => {
    const { scheduler } = await newProcess('worker', { REDIS_URL: DEAD_REDIS_URL });
    let runs = 0;
    scheduler.registerJob({
      name: 'sem-redis',
      intervalSeconds: 0.05,
      run: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    scheduler.onApplicationBootstrap();
    await sleep(400);
    expect(runs).toBe(0);
  });
});

describe('ConsumerRegistry (RabbitMQ local)', () => {
  const AMQP_PREFIX = uniquePrefix('registry');
  const services: { amqp: AmqpService; registry: ConsumerRegistry }[] = [];

  async function newProcess(role: Role, overrides: EnvOverrides = {}) {
    const config = testConfig({ PROCESS_ROLE: role, AMQP_PREFIX, ...overrides });
    const amqp = new AmqpService(config);
    amqp.tuning.shutdownTimeoutMs = 2_000;
    await amqp.onModuleInit();
    const registry = new ConsumerRegistry(config, amqp);
    const item = { amqp, registry };
    services.push(item);
    return item;
  }

  afterEach(async () => {
    for (const { registry, amqp } of services.splice(0)) {
      await registry.onModuleDestroy();
      await amqp.onModuleDestroy();
    }
  });
  afterAll(async () => {
    await cleanupAmqp(AMQP_PREFIX);
  });

  it('papel api: o registro é guardado, mas nada é consumido', async () => {
    const { amqp, registry } = await newProcess('api');
    let calls = 0;
    registry.register(QUEUES.MEDIA_PROCESS, () => {
      calls += 1;
      return Promise.resolve();
    });
    registry.onApplicationBootstrap();
    await amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: randomUUID() });
    await sleep(400);

    expect(calls).toBe(0);
    expect(registry.registeredQueues).toEqual(['midia.processar']);
    expect(registry.activeQueues).toEqual([]);
    expect(await inspectQueue(AMQP_PREFIX, QUEUES.MEDIA_PROCESS)).toEqual({
      ready: 1,
      consumers: 0,
      dead: 0,
    });
  });

  it('papel worker: os consumidores começam só no bootstrap e processam o que a API publicou', async () => {
    const api = await newProcess('api');
    const worker = await newProcess('worker');
    const received: string[] = [];
    worker.registry.register(QUEUES.MEDIA_PROCESS, ({ mediaAssetId }) => {
      received.push(mediaAssetId);
      return Promise.resolve();
    });
    const mediaAssetId = randomUUID();
    await api.amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId });
    await sleep(200);
    expect(worker.registry.activeQueues).toEqual([]); // registrado, ainda não iniciado

    worker.registry.onApplicationBootstrap();
    expect(worker.registry.activeQueues).toEqual(['midia.processar']);
    // Recebe a mensagem deste teste e a que o teste do papel `api` deixou na fila.
    await until(() => received.includes(mediaAssetId), 5_000, 'mensagem consumida');
    await until(
      async () => (await inspectQueue(AMQP_PREFIX, QUEUES.MEDIA_PROCESS)).ready === 0,
      5_000,
      'fila vazia',
    );
  });

  it('concorrência padrão: PUBLISH_CONCURRENCY nas filas publicar.* e 1 nas demais; a opção explícita vence', async () => {
    const { amqp, registry } = await newProcess('all', { PUBLISH_CONCURRENCY: '3' });
    const track = () => {
      const state = { running: 0, max: 0, done: 0 };
      const handler = async (): Promise<void> => {
        state.running += 1;
        state.max = Math.max(state.max, state.running);
        await sleep(100);
        state.running -= 1;
        state.done += 1;
      };
      return { state, handler };
    };
    const publish = track();
    const metrics = track();
    const tokens = track();
    registry.register(QUEUES.PUBLISH_YOUTUBE, publish.handler);
    registry.register(QUEUES.METRICS_COLLECT, metrics.handler);
    registry.register(QUEUES.TOKENS_REFRESH, tokens.handler, { concurrency: 2 });
    registry.onApplicationBootstrap();

    await Promise.all(
      Array.from({ length: 8 }, () => [
        amqp.publish(QUEUES.PUBLISH_YOUTUBE, { targetId: randomUUID() }),
        amqp.publish(QUEUES.METRICS_COLLECT, { kind: 'target', id: randomUUID() }),
        amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId: randomUUID() }),
      ]).flat(),
    );
    await until(
      () => publish.state.done === 8 && metrics.state.done === 8 && tokens.state.done === 8,
      10_000,
      'todas processadas',
    );
    expect(publish.state.max).toBe(3);
    expect(metrics.state.max).toBe(1);
    expect(tokens.state.max).toBe(2);
  });

  it('um handler por fila; registrar depois do bootstrap inicia na hora; o encerramento espera o handler', async () => {
    const { amqp, registry } = await newProcess('worker');
    registry.onApplicationBootstrap();
    let finished = 0;
    let started = 0;
    registry.register(QUEUES.PUBLISH_FACEBOOK, async () => {
      started += 1;
      await sleep(300);
      finished += 1;
    });
    expect(registry.activeQueues).toEqual(['publicar.facebook']);
    expect(() => registry.register(QUEUES.PUBLISH_FACEBOOK, () => Promise.resolve())).toThrow();
    expect(() =>
      registry.register(QUEUES.PUBLISH_TIKTOK, () => Promise.resolve(), { concurrency: 0 }),
    ).toThrow();

    await amqp.publish(QUEUES.PUBLISH_FACEBOOK, { targetId: randomUUID() });
    await until(() => started === 1, 5_000, 'handler iniciado');
    await registry.onModuleDestroy();
    expect(finished).toBe(1);
    expect(registry.activeQueues).toEqual([]);
    expect(await inspectQueue(AMQP_PREFIX, QUEUES.PUBLISH_FACEBOOK)).toEqual({
      ready: 0,
      consumers: 0,
      dead: 0,
    });
  });
});

describe('WorkerModule no contexto da aplicação (papel worker, sem HTTP do Nest)', () => {
  const REDIS_PREFIX = uniquePrefix('worker-ctx');
  const AMQP_PREFIX = uniquePrefix('worker-ctx');
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.drop();
    await cleanupRedis(REDIS_PREFIX);
    await cleanupAmqp(AMQP_PREFIX);
  });

  async function boot(role: Role, port: number) {
    const config = testConfig({
      PROCESS_ROLE: role,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATABASE_URL: database.url,
      REDIS_PREFIX,
      AMQP_PREFIX,
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, PrismaModule, InfraModule, WorkerModule],
    })
      .overrideProvider(AppConfig)
      .useValue(config)
      .compile();
    await moduleRef.init(); // como NestFactory.createApplicationContext: onModuleInit + onApplicationBootstrap
    return moduleRef;
  }

  /** Porta alta aleatória (fora das reservadas da máquina). */
  const randomPort = (): number => 20_000 + Math.floor(Math.random() * 20_000);

  it('papel worker: servidor de saúde em PORT, jobs e consumidores registrados por outros módulos funcionam', async () => {
    const port = randomPort();
    const app = await boot('worker', port);
    try {
      expect(app.get(WorkerHealthServer).port).toBe(port);

      const live = await fetch(`http://127.0.0.1:${port}/health`);
      expect(live.status).toBe(200);
      expect(await live.json()).toEqual({
        status: 'ok',
        version: expect.any(String) as string,
        role: 'worker',
        uptimeSeconds: expect.any(Number) as number,
      });
      expect(live.headers.get('cache-control')).toBe('no-store');

      // Com a suíte inteira em paralelo o RabbitMQ pode demorar mais que a espera da subida para declarar as filas.
      expect(await app.get(AmqpService).waitUntilReady(20_000)).toBe(true);
      const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({
        status: 'ok',
        checks: { database: 'up', redis: 'up', rabbitmq: 'up' },
      });

      // Mesmos caminhos com o prefixo da API, consulta com query string, e o resto é 404/405.
      expect((await fetch(`http://127.0.0.1:${port}/api/v1/health?x=1`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/api/v1/config`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/health`, { method: 'POST' })).status).toBe(405);

      // É o que as próximas ondas fazem: registrar um job e um consumidor e vê-los trabalhar.
      let jobRuns = 0;
      const consumed: string[] = [];
      app.get(SchedulerService).registerJob({
        name: 'onda-seguinte',
        intervalSeconds: 0.1,
        run: () => {
          jobRuns += 1;
          return Promise.resolve();
        },
      });
      app.get(ConsumerRegistry).register(QUEUES.TOKENS_REFRESH, ({ socialAccountId }) => {
        consumed.push(socialAccountId);
        return Promise.resolve();
      });
      const socialAccountId = randomUUID();
      await app.get(AmqpService).publish(QUEUES.TOKENS_REFRESH, { socialAccountId });
      await until(
        () => jobRuns >= 2 && consumed.includes(socialAccountId),
        5_000,
        'job e consumidor em ação',
      );
    } finally {
      await app.close();
    }
    // Encerrado: a porta foi liberada.
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });

  it('papéis all e api: sem servidor de saúde próprio (quem responde é o HTTP do Nest)', async () => {
    for (const role of ['all', 'api'] as const) {
      const port = randomPort();
      const app = await boot(role, port);
      try {
        expect(app.get(WorkerHealthServer).port).toBeUndefined();
        await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
      } finally {
        await app.close();
      }
    }
  });
});
