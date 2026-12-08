import { randomUUID } from 'node:crypto';
import amqplib from 'amqplib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AmqpPublishError,
  AmqpService,
  type ConsumerHandle,
  type MessageContext,
} from '../../src/infra/amqp/amqp.service.js';
import {
  deadExchange,
  deadQueueName,
  QUEUE_NAMES,
  queueName,
  QUEUES,
  workExchange,
} from '../../src/infra/amqp/topology.js';
import {
  cleanupAmqp,
  DEAD_AMQP_URL,
  drainDeadQueue,
  inspectQueue,
  publishRaw,
  quietLogs,
  sleep,
  startTcpProxy,
  TEST_AMQP_URL,
  testConfig,
  type TcpProxy,
  uniquePrefix,
  until,
} from './support.js';

quietLogs();

/** Um AmqpService com tempos curtos (como um processo da aplicação, com a sua própria conexão). */
async function startService(prefix: string, url: string = TEST_AMQP_URL): Promise<AmqpService> {
  const service = new AmqpService(testConfig({ AMQP_PREFIX: prefix, AMQP_URL: url }));
  Object.assign(service.tuning, {
    initialConnectTimeoutMs: 3_000,
    publishTimeoutMs: 1_500,
    shutdownTimeoutMs: 3_000,
    reconnectSeconds: 0.3,
    recoveryDelayMs: 300,
  });
  await service.onModuleInit();
  return service;
}

describe('RabbitMQ (integração com o broker local)', () => {
  const PREFIX = uniquePrefix('amqp');
  let amqp: AmqpService;
  const handles: ConsumerHandle[] = [];

  beforeAll(async () => {
    amqp = await startService(PREFIX);
  });
  afterEach(async () => {
    await Promise.all(handles.splice(0).map((handle) => handle.stop()));
  });
  afterAll(async () => {
    await amqp.onModuleDestroy();
    await cleanupAmqp(PREFIX);
  });

  it('declara a topologia: exchanges, as sete filas e as sete filas mortas, com o prefixo', async () => {
    expect(await amqp.checkHealth()).toBe(true);
    const connection = await amqplib.connect(TEST_AMQP_URL);
    try {
      const channel = await connection.createChannel();
      await channel.checkExchange(workExchange(PREFIX));
      await channel.checkExchange(deadExchange(PREFIX));
      for (const queue of QUEUE_NAMES) {
        expect((await channel.checkQueue(queueName(PREFIX, queue))).queue).toBe(`${PREFIX}.${queue}`);
        expect((await channel.checkQueue(deadQueueName(PREFIX, queue))).queue).toBe(
          `${PREFIX}.${queue}.morta`,
        );
      }
    } finally {
      await connection.close();
    }
  });

  it('publicar -> consumir -> ack: o handler recebe a mensagem validada e a fila esvazia', async () => {
    const targetId = randomUUID();
    const received: { message: { targetId: string }; context: MessageContext }[] = [];
    handles.push(
      amqp.consume(QUEUES.PUBLISH_INSTAGRAM, (message, context) => {
        received.push({ message, context });
        return Promise.resolve();
      }),
    );
    await amqp.publish(QUEUES.PUBLISH_INSTAGRAM, { targetId });

    await until(() => received.length === 1, 5_000, 'mensagem consumida');
    expect(received[0]?.message).toEqual({ targetId });
    expect(received[0]?.context).toEqual({
      queue: 'publicar.instagram',
      messageId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      redelivered: false,
    });

    // Confirmada: ao parar o consumidor nada volta para a fila nem vai para a fila morta.
    await handles.pop()?.stop();
    expect(await inspectQueue(PREFIX, QUEUES.PUBLISH_INSTAGRAM)).toEqual({ ready: 0, consumers: 0, dead: 0 });
    expect(received).toHaveLength(1);
  });

  it('a mensagem é persistente e só chega à fila do próprio nome', async () => {
    const mediaAssetId = randomUUID();
    await amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId });
    expect((await inspectQueue(PREFIX, QUEUES.MEDIA_PROCESS)).ready).toBe(1);
    for (const queue of QUEUE_NAMES.filter((name) => name !== QUEUES.MEDIA_PROCESS)) {
      expect((await inspectQueue(PREFIX, queue)).ready, queue).toBe(0);
    }
    const connection = await amqplib.connect(TEST_AMQP_URL);
    try {
      const channel = await connection.createChannel();
      const message = await channel.get(queueName(PREFIX, QUEUES.MEDIA_PROCESS), { noAck: true });
      if (!message) throw new Error('mensagem não encontrada');
      expect(JSON.parse(message.content.toString())).toEqual({ mediaAssetId });
      expect(message.properties.deliveryMode).toBe(2);
      expect(message.properties.contentType).toBe('application/json');
      expect(message.fields.exchange).toBe(workExchange(PREFIX));
    } finally {
      await connection.close();
    }
  });

  it('publish valida a mensagem pelo schema da fila e não envia a inválida', async () => {
    await expect(amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId: 'nao-e-uuid' })).rejects.toThrow();
    // @ts-expect-error mensagem de outra fila: o tipo é inferido pelo nome da fila
    await expect(amqp.publish(QUEUES.TOKENS_REFRESH, { targetId: randomUUID() })).rejects.toThrow();
    expect((await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH)).ready).toBe(0);
  });

  it('handler que lança: a mensagem vai para a fila morta e NÃO é recolocada na fila', async () => {
    const socialAccountId = randomUUID();
    let calls = 0;
    handles.push(
      amqp.consume(QUEUES.TOKENS_REFRESH, () => {
        calls += 1;
        return Promise.reject(new Error('falha proposital'));
      }),
    );
    await amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId });

    await until(
      async () => (await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH)).dead === 1,
      5_000,
      'fila morta',
    );
    await sleep(300); // tempo para uma eventual reentrega indevida
    expect(calls).toBe(1);
    expect((await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH)).ready).toBe(0);

    const dead = await drainDeadQueue(PREFIX, QUEUES.TOKENS_REFRESH);
    expect(dead).toHaveLength(1);
    expect(JSON.parse(dead[0]?.content.toString() ?? '')).toEqual({ socialAccountId });
    expect(dead[0]?.properties.headers?.['x-death']?.[0]).toMatchObject({
      reason: 'rejected',
      queue: queueName(PREFIX, QUEUES.TOKENS_REFRESH),
    });
  });

  it('handler que lança de forma síncrona também manda para a fila morta', async () => {
    handles.push(
      amqp.consume(QUEUES.TOKENS_REFRESH, () => {
        throw new Error('erro síncrono');
      }),
    );
    await amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId: randomUUID() });
    await until(
      async () => (await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH)).dead === 1,
      5_000,
      'fila morta',
    );
    expect(await drainDeadQueue(PREFIX, QUEUES.TOKENS_REFRESH)).toHaveLength(1);
  });

  it('mensagem inválida (não é JSON, formato errado, id inválido): fila morta, sem chamar o handler', async () => {
    let calls = 0;
    const good = randomUUID();
    const seen: string[] = [];
    handles.push(
      amqp.consume(QUEUES.METRICS_COLLECT, (message) => {
        calls += 1;
        seen.push(message.id);
        return Promise.resolve();
      }),
    );
    await publishRaw(PREFIX, QUEUES.METRICS_COLLECT, Buffer.from('isto não é json'));
    await publishRaw(
      PREFIX,
      QUEUES.METRICS_COLLECT,
      Buffer.from(JSON.stringify({ kind: 'conta', id: good })),
    );
    await publishRaw(
      PREFIX,
      QUEUES.METRICS_COLLECT,
      Buffer.from(JSON.stringify({ kind: 'target', id: '123' })),
    );
    await publishRaw(PREFIX, QUEUES.METRICS_COLLECT, Buffer.from('null'));
    // Uma mensagem válida no meio continua sendo processada normalmente.
    await amqp.publish(QUEUES.METRICS_COLLECT, { kind: 'profile', id: good });

    await until(
      async () => (await inspectQueue(PREFIX, QUEUES.METRICS_COLLECT)).dead === 4,
      5_000,
      '4 na fila morta',
    );
    await until(() => calls === 1, 5_000, 'mensagem válida consumida');
    expect(seen).toEqual([good]);
    expect((await inspectQueue(PREFIX, QUEUES.METRICS_COLLECT)).ready).toBe(0);
    const dead = await drainDeadQueue(PREFIX, QUEUES.METRICS_COLLECT);
    expect(dead.map((message) => message.content.toString()).sort()).toEqual(
      [
        'isto não é json',
        JSON.stringify({ kind: 'conta', id: good }),
        JSON.stringify({ kind: 'target', id: '123' }),
        'null',
      ].sort(),
    );
  });

  it('concorrência respeitada: nunca mais que `concurrency` handlers ao mesmo tempo', async () => {
    const total = 12;
    let running = 0;
    let maxRunning = 0;
    let done = 0;
    handles.push(
      amqp.consume(
        QUEUES.PUBLISH_FACEBOOK,
        async () => {
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          await sleep(120);
          running -= 1;
          done += 1;
        },
        { concurrency: 3 },
      ),
    );
    await Promise.all(
      Array.from({ length: total }, () => amqp.publish(QUEUES.PUBLISH_FACEBOOK, { targetId: randomUUID() })),
    );

    await until(() => done === total, 10_000, 'todas processadas');
    expect(maxRunning).toBe(3);
    expect(await inspectQueue(PREFIX, QUEUES.PUBLISH_FACEBOOK)).toMatchObject({ ready: 0, dead: 0 });
  });

  it('concorrência padrão é 1: as mensagens são processadas uma a uma, em ordem', async () => {
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const order: string[] = [];
    let running = 0;
    let maxRunning = 0;
    handles.push(
      amqp.consume(QUEUES.PUBLISH_TIKTOK, async ({ targetId }) => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await sleep(40);
        order.push(targetId);
        running -= 1;
      }),
    );
    for (const targetId of ids) await amqp.publish(QUEUES.PUBLISH_TIKTOK, { targetId });
    await until(() => order.length === ids.length, 5_000, 'todas processadas');
    expect(maxRunning).toBe(1);
    expect(order).toEqual(ids);
    expect(() => amqp.consume(QUEUES.PUBLISH_TIKTOK, () => Promise.resolve(), { concurrency: 0 })).toThrow();
  });

  it('stop(): para de receber, espera o handler em andamento e deixa o resto na fila', async () => {
    let started = 0;
    let finished = 0;
    const handle = amqp.consume(QUEUES.PUBLISH_YOUTUBE, async () => {
      started += 1;
      await sleep(500);
      finished += 1;
    });
    for (let index = 0; index < 3; index += 1)
      await amqp.publish(QUEUES.PUBLISH_YOUTUBE, { targetId: randomUUID() });
    await until(() => started === 1, 5_000, 'primeiro handler iniciado');

    const stopping = handle.stop();
    await stopping;
    expect(finished).toBe(1); // esperou o que estava em andamento
    expect(started).toBe(1); // e não começou outro
    await expect(handle.stop()).resolves.toBeUndefined(); // idempotente

    // As outras duas continuam na fila, intactas, para o próximo consumidor.
    expect(await inspectQueue(PREFIX, QUEUES.PUBLISH_YOUTUBE)).toEqual({ ready: 2, consumers: 0, dead: 0 });
    const rest: boolean[] = [];
    handles.push(
      amqp.consume(QUEUES.PUBLISH_YOUTUBE, (_message, context) => {
        rest.push(context.redelivered);
        return Promise.resolve();
      }),
    );
    await until(() => rest.length === 2, 5_000, 'restante consumido');
  });

  it('stop() com handler que passa do tempo limite: encerra mesmo assim e a mensagem é entregue de novo', async () => {
    const slow = await startService(PREFIX);
    slow.tuning.shutdownTimeoutMs = 300;
    const targetId = randomUUID();
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstStarted = false;
    const handle = slow.consume(QUEUES.PUBLISH_INSTAGRAM, async () => {
      firstStarted = true;
      await blocked;
    });
    await slow.publish(QUEUES.PUBLISH_INSTAGRAM, { targetId });
    await until(() => firstStarted, 5_000, 'handler lento iniciado');

    const startedAt = Date.now();
    await handle.stop();
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    // Sem confirmação, o broker devolve a mensagem para a fila: outro consumidor a recebe como reentrega.
    const redelivered: MessageContext[] = [];
    handles.push(
      amqp.consume(QUEUES.PUBLISH_INSTAGRAM, (_message, context) => {
        redelivered.push(context);
        return Promise.resolve();
      }),
    );
    await until(() => redelivered.length === 1, 5_000, 'reentrega');
    expect(redelivered[0]?.redelivered).toBe(true);

    // O handler antigo termina depois: a confirmação tardia é descartada sem derrubar nada.
    release();
    await sleep(100);
    expect(await amqp.checkHealth()).toBe(true);
    await slow.onModuleDestroy();
    expect(await inspectQueue(PREFIX, QUEUES.PUBLISH_INSTAGRAM)).toMatchObject({ ready: 0, dead: 0 });
  });

  it('consumidor registrado logo depois de outro parar não tem a conexão derrubada pela recuperação', async () => {
    // Parar um consumidor fecha o canal dele e agenda a conferência de recuperação. Se ela disparar enquanto o
    // consumidor seguinte ainda abre o canal, não pode tratá-lo como "parado" e forçar uma reconexão.
    const service = await startService(PREFIX);
    service.tuning.recoveryDelayMs = 1;
    try {
      for (let round = 0; round < 5; round += 1) {
        const first = service.consume(QUEUES.METRICS_COLLECT, () => Promise.resolve());
        await sleep(30);
        await first.stop();
        const received: string[] = [];
        const second = service.consume(QUEUES.METRICS_COLLECT, (message) => {
          received.push(message.id);
          return Promise.resolve();
        });
        const id = randomUUID();
        // Com a conexão derrubada no meio, esta publicação rejeitaria com "channel closed".
        await service.publish(QUEUES.METRICS_COLLECT, { kind: 'target', id });
        await until(() => received.includes(id), 5_000, 'mensagem consumida pelo consumidor novo');
        expect(await service.checkHealth()).toBe(true);
        await second.stop();
      }
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('mensagem sem fila de destino: publish rejeita em vez de perder a mensagem em silêncio', async () => {
    const connection = await amqplib.connect(TEST_AMQP_URL);
    const channel = await connection.createChannel();
    const queue = queueName(PREFIX, QUEUES.MEDIA_PROCESS);
    try {
      await channel.purgeQueue(queue);
      await channel.unbindQueue(queue, workExchange(PREFIX), QUEUES.MEDIA_PROCESS);
      await expect(amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: randomUUID() })).rejects.toBeInstanceOf(
        AmqpPublishError,
      );
      expect((await channel.checkQueue(queue)).messageCount).toBe(0);
    } finally {
      await channel.bindQueue(queue, workExchange(PREFIX), QUEUES.MEDIA_PROCESS);
      await connection.close();
    }
    await expect(amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: randomUUID() })).resolves.toBeUndefined();
    const purge = await amqplib.connect(TEST_AMQP_URL);
    await (await purge.createChannel()).purgeQueue(queue);
    await purge.close();
  });

  it('fila apagada com o consumidor ligado: a topologia é refeita e o consumo volta sozinho', async () => {
    const received: string[] = [];
    handles.push(
      amqp.consume(QUEUES.TOKENS_REFRESH, ({ socialAccountId }) => {
        received.push(socialAccountId);
        return Promise.resolve();
      }),
    );
    await until(
      async () => (await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH)).consumers === 1,
      5_000,
      'consumidor ligado',
    );

    const connection = await amqplib.connect(TEST_AMQP_URL);
    await (await connection.createChannel()).deleteQueue(queueName(PREFIX, QUEUES.TOKENS_REFRESH));
    await connection.close();

    // O broker cancela o consumidor; o serviço força a reconexão, redeclara a fila e volta a consumir.
    await until(
      async () =>
        (await amqp.checkHealth()) &&
        (await inspectQueue(PREFIX, QUEUES.TOKENS_REFRESH).catch(() => null))?.consumers === 1,
      10_000,
      'consumidor religado',
    );
    const socialAccountId = randomUUID();
    await amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId });
    await until(() => received.includes(socialAccountId), 5_000, 'mensagem consumida depois da recuperação');
  });
});

describe('RabbitMQ: queda e volta do broker (proxy TCP)', () => {
  const PREFIX = uniquePrefix('amqp-queda');
  let proxy: TcpProxy;
  let amqp: AmqpService;

  beforeAll(async () => {
    const target = new URL(TEST_AMQP_URL);
    proxy = await startTcpProxy(target.hostname, Number(target.port));
    target.port = String(proxy.port);
    amqp = await startService(PREFIX, target.toString());
  });
  afterAll(async () => {
    await amqp.onModuleDestroy();
    await proxy.close();
    await cleanupAmqp(PREFIX);
  });

  it('com o broker fora do ar a saúde cai e publish rejeita; quando volta, reconecta, redeclara e segue consumindo', async () => {
    const received: { targetId: string; redelivered: boolean }[] = [];
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inFlightId = randomUUID();
    amqp.consume(
      QUEUES.PUBLISH_TIKTOK,
      async ({ targetId }, context) => {
        received.push({ targetId, redelivered: context.redelivered });
        // A primeira entrega fica em andamento durante a queda.
        if (targetId === inFlightId && !context.redelivered) await blocked;
      },
      { concurrency: 2 },
    );
    await amqp.publish(QUEUES.PUBLISH_TIKTOK, { targetId: inFlightId });
    await until(() => received.length === 1, 5_000, 'mensagem em andamento');
    expect(await amqp.checkHealth()).toBe(true);

    // ── Queda ──
    await proxy.down();
    await until(async () => !(await amqp.checkHealth()), 5_000, 'saúde em baixa');
    const startedAt = Date.now();
    await expect(amqp.publish(QUEUES.PUBLISH_TIKTOK, { targetId: randomUUID() })).rejects.toBeInstanceOf(
      AmqpPublishError,
    );
    expect(Date.now() - startedAt).toBeLessThan(3_000);

    // Com o broker "fora", alguém apaga tudo: a reconexão precisa redeclarar a topologia inteira.
    await cleanupAmqp(PREFIX);

    // ── Volta ──
    await proxy.up();
    expect(await amqp.waitUntilReady(10_000)).toBe(true);
    for (const queue of QUEUE_NAMES) {
      expect(await inspectQueue(PREFIX, queue)).toMatchObject({ ready: 0, dead: 0 });
    }

    const afterId = randomUUID();
    await amqp.publish(QUEUES.PUBLISH_TIKTOK, { targetId: afterId });
    await until(() => received.some((item) => item.targetId === afterId), 5_000, 'consumo depois da volta');

    // O handler que estava em andamento termina agora: a confirmação do canal antigo é descartada sem
    // derrubar o canal novo, e o serviço continua saudável e consumindo.
    release();
    await sleep(200);
    expect(await amqp.checkHealth()).toBe(true);
    const lastId = randomUUID();
    await amqp.publish(QUEUES.PUBLISH_TIKTOK, { targetId: lastId });
    await until(() => received.some((item) => item.targetId === lastId), 5_000, 'consumo continua');
    expect(await inspectQueue(PREFIX, QUEUES.PUBLISH_TIKTOK)).toMatchObject({
      ready: 0,
      dead: 0,
      consumers: 1,
    });
  });
});

describe('RabbitMQ fora do ar na subida (tolerância)', () => {
  it('sobe sem lançar, informa saúde em baixa, rejeita publish no prazo e encerra sem ficar pendurado', async () => {
    const amqp = new AmqpService(
      testConfig({ AMQP_URL: DEAD_AMQP_URL, AMQP_PREFIX: uniquePrefix('amqp-morto') }),
    );
    Object.assign(amqp.tuning, {
      initialConnectTimeoutMs: 300,
      publishTimeoutMs: 300,
      reconnectSeconds: 0.2,
    });

    let startedAt = Date.now();
    await amqp.onModuleInit();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(await amqp.checkHealth()).toBe(false);

    // Registrar um consumidor não espera a conexão.
    const handle = amqp.consume(QUEUES.MEDIA_PROCESS, () => Promise.resolve());
    startedAt = Date.now();
    await expect(amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: randomUUID() })).rejects.toBeInstanceOf(
      AmqpPublishError,
    );
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    startedAt = Date.now();
    await handle.stop();
    await amqp.onModuleDestroy();
    expect(Date.now() - startedAt).toBeLessThan(6_000);
    await expect(amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: randomUUID() })).rejects.toBeInstanceOf(
      AmqpPublishError,
    );
    expect(() => amqp.consume(QUEUES.MEDIA_PROCESS, () => Promise.resolve())).toThrow();
  });
});
