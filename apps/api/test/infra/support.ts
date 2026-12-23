import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { Logger } from '@nestjs/common';
import amqplib, { type GetMessage } from 'amqplib';
import { Redis } from 'ioredis';
import { AppConfig } from '../../src/config/app-config.js';
import { type Env, loadEnv } from '../../src/config/env.js';
import { deadQueueName, deleteTopology, type QueueName, queueName } from '../../src/infra/amqp/topology.js';

/**
 * Apoio aos testes de integração da infraestrutura (Redis e RabbitMQ locais).
 *
 * Cada ARQUIVO de teste usa um prefixo único (`uniquePrefix`) em REDIS_PREFIX e AMQP_PREFIX e, no `afterAll`,
 * apaga o que criou com `cleanupRedis` / `cleanupAmqp`. As próximas ondas podem usar estas mesmas funções.
 */
export const TEST_REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:6399';
export const TEST_AMQP_URL = process.env['TEST_AMQP_URL'] ?? 'amqp://polvo:polvo@127.0.0.1:5682';
/** Porta local sem nada escutando: simula a dependência fora do ar. */
export const DEAD_REDIS_URL = 'redis://127.0.0.1:1';
export const DEAD_AMQP_URL = 'amqp://octopus:octopus@127.0.0.1:1';

/**
 * Cala o logger padrão do Nest nos testes (os serviços registram quedas e erros simulados de propósito).
 * Para ver os logs ao depurar: TEST_LOGS=1.
 */
export function quietLogs(): void {
  if (!process.env['TEST_LOGS']) Logger.overrideLogger(false);
}

/** Prefixo exclusivo do arquivo de teste: `test-<rótulo>-<aleatório>`. */
export function uniquePrefix(label: string): string {
  return `test-${label}-${randomBytes(5).toString('hex')}`;
}

export type EnvOverrides = Partial<Record<keyof Env, string>>;

/** AppConfig de teste. Sem DATABASE_URL, usa um endereço inerte (os testes sem banco nunca conectam). */
export function testConfig(overrides: EnvOverrides = {}): AppConfig {
  return new AppConfig(
    loadEnv({
      APP_ENV: 'local',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://octopus:octopus@127.0.0.1:1/inexistente',
      REDIS_URL: TEST_REDIS_URL,
      AMQP_URL: TEST_AMQP_URL,
      ...overrides,
    }),
  );
}

/** Apaga todas as chaves `${prefix}:*` (SCAN + UNLINK). Devolve quantas apagou. */
export async function cleanupRedis(prefix: string, url: string = TEST_REDIS_URL): Promise<number> {
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  try {
    let removed = 0;
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) removed += await redis.unlink(...keys);
    } while (cursor !== '0');
    return removed;
  } finally {
    redis.disconnect();
  }
}

/** Chaves `${prefix}:*` existentes (para conferir o que um serviço gravou). */
export async function redisKeys(prefix: string, url: string = TEST_REDIS_URL): Promise<string[]> {
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  try {
    const found: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);
      cursor = next;
      found.push(...keys);
    } while (cursor !== '0');
    return found.sort();
  } finally {
    redis.disconnect();
  }
}

/** Apaga as exchanges e filas do prefixo (as mensagens que restarem são perdidas). */
export async function cleanupAmqp(prefix: string, url: string = TEST_AMQP_URL): Promise<void> {
  const connection = await amqplib.connect(url);
  try {
    const channel = await connection.createChannel();
    await deleteTopology(channel, prefix);
    await channel.close();
  } finally {
    await connection.close();
  }
}

export interface QueueSnapshot {
  /** Mensagens prontas na fila de trabalho. */
  ready: number;
  /** Consumidores ligados à fila de trabalho. */
  consumers: number;
  /** Mensagens na fila morta. */
  dead: number;
}

/** Situação de uma fila e da sua fila morta. */
export async function inspectQueue(
  prefix: string,
  queue: QueueName,
  url: string = TEST_AMQP_URL,
): Promise<QueueSnapshot> {
  const connection = await amqplib.connect(url);
  try {
    const channel = await connection.createChannel();
    // Fila inexistente fecha o canal com erro: a Promise rejeita e o evento `error` não pode ficar sem ouvinte.
    channel.on('error', () => undefined);
    const work = await channel.checkQueue(queueName(prefix, queue));
    const dead = await channel.checkQueue(deadQueueName(prefix, queue));
    return { ready: work.messageCount, consumers: work.consumerCount, dead: dead.messageCount };
  } finally {
    await connection.close();
  }
}

/** Retira (e confirma) todas as mensagens da fila morta. */
export async function drainDeadQueue(
  prefix: string,
  queue: QueueName,
  url: string = TEST_AMQP_URL,
): Promise<GetMessage[]> {
  const connection = await amqplib.connect(url);
  try {
    const channel = await connection.createChannel();
    const messages: GetMessage[] = [];
    for (;;) {
      const message = await channel.get(deadQueueName(prefix, queue), { noAck: true });
      if (!message) break;
      messages.push(message);
    }
    return messages;
  } finally {
    await connection.close();
  }
}

/** Publica bytes crus direto na fila de trabalho (para simular mensagens inválidas de outro sistema). */
export async function publishRaw(
  prefix: string,
  queue: QueueName,
  content: Buffer,
  url: string = TEST_AMQP_URL,
): Promise<void> {
  const connection = await amqplib.connect(url);
  try {
    const channel = await connection.createConfirmChannel();
    channel.sendToQueue(queueName(prefix, queue), content, { persistent: true });
    await channel.waitForConfirms();
  } finally {
    await connection.close();
  }
}

/** Espera `check` ficar verdadeiro (consulta a cada 20 ms). Lança se o tempo esgotar. */
export async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  what = 'condição',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`Tempo esgotado esperando: ${what}`);
    await sleep(20);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Proxy TCP local para simular a QUEDA e a VOLTA de uma dependência sem mexer nos contêineres (que outros
 * processos também usam): aponte o serviço para `url` em vez do endereço real, chame `down()` para derrubar as
 * conexões e parar de aceitar novas, e `up()` para voltar a aceitar na MESMA porta.
 */
export interface TcpProxy {
  port: number;
  /** Derruba as conexões abertas e para de aceitar novas. */
  down(): Promise<void>;
  /** Volta a aceitar conexões na mesma porta. */
  up(): Promise<void>;
  close(): Promise<void>;
}

export async function startTcpProxy(targetHost: string, targetPort: number): Promise<TcpProxy> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, targetHost);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  const listen = (port: number): Promise<void> =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  const stop = (): Promise<void> =>
    new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });

  await listen(0);
  const { port } = server.address() as net.AddressInfo;
  return { port, down: stop, up: () => listen(port), close: stop };
}

/**
 * REDE DE SEGURANÇA para o teardown global: apaga TODAS as filas e exchanges cujo nome começa com `startsWith`
 * (ex.: o prefixo da execução, `octopus-test-<runId>`), inclusive as de arquivos de teste que morreram antes do
 * `afterAll`. O AMQP não lista filas, então usa a API de gerenciamento do RabbitMQ (porta 15682 no ambiente
 * local; outra base em TEST_RABBIT_MANAGEMENT_URL). Prefixos com conexão viva são preservados.
 */
export async function sweepAmqp(
  startsWith: string,
  amqpUrl: string = TEST_AMQP_URL,
): Promise<{ queues: number; exchanges: number }> {
  if (startsWith.length < 5) throw new Error('sweepAmqp exige um prefixo específico');
  const amqp = new URL(amqpUrl);
  const base = process.env['TEST_RABBIT_MANAGEMENT_URL'] ?? `http://${amqp.hostname}:1${amqp.port}`;
  const vhost = encodeURIComponent(decodeURIComponent(amqp.pathname.slice(1)) || '/');
  const authorization = `Basic ${Buffer.from(`${decodeURIComponent(amqp.username)}:${decodeURIComponent(amqp.password)}`).toString('base64')}`;
  const call = async (method: 'GET' | 'DELETE', path: string): Promise<unknown> => {
    const response = await fetch(`${base}/api${path}`, { method, headers: { authorization } });
    if (method === 'GET' && !response.ok)
      throw new Error(`API de gerenciamento do RabbitMQ: HTTP ${response.status}`);
    return method === 'GET' ? response.json() : undefined;
  };
  const names = async (path: string): Promise<string[]> =>
    ((await call('GET', path)) as { name: string }[])
      .map((item) => item.name)
      .filter((name) => name.startsWith(startsWith));

  // Lista as filas ANTES das conexões: um teste que começar no meio da varredura não entra na lista de filas.
  const queues = await names(`/queues/${vhost}?columns=name`);
  const exchanges = await names(`/exchanges/${vhost}?columns=name`);
  const connections = (await call('GET', '/connections?columns=client_properties')) as {
    client_properties?: { connection_name?: string };
  }[];
  const live = connections.map((item) => item.client_properties?.connection_name ?? '').filter(Boolean);
  // "<prefixo>.trabalhos", "<prefixo>.mortas" ou "<prefixo>.<fila>[.morta]" -> "<prefixo>"
  const prefixOf = (name: string): string =>
    name.replace(/\.(trabalhos|mortas)$/, '').replace(/\.(publicar|midia|metricas|tokens)\.[a-z.]+$/, '');
  const inUse = (name: string): boolean =>
    live.some((connection) => connection.startsWith(`${prefixOf(name)}-`));

  const removed = { queues: 0, exchanges: 0 };
  for (const name of queues) {
    if (inUse(name)) continue;
    await call('DELETE', `/queues/${vhost}/${encodeURIComponent(name)}`);
    removed.queues += 1;
  }
  for (const name of exchanges) {
    if (inUse(name)) continue;
    await call('DELETE', `/exchanges/${vhost}/${encodeURIComponent(name)}`);
    removed.exchanges += 1;
  }
  return removed;
}
