import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';
import { AppConfig } from '../../config/app-config.js';
import { joinRedisKey } from './redis.keys.js';

type ChannelListener = (message: string) => void;

const CONNECT_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 5_000;
const DEFAULT_PING_TIMEOUT_MS = 1_500;
const INITIAL_CONNECT_TIMEOUT_MS = 3_000;
const QUIT_TIMEOUT_MS = 2_000;

/** Nova tentativa de conexão com espera crescente (250 ms, 500 ms ... até 3 s), para sempre. */
const retryStrategy = (times: number): number => Math.min(times * 250, 3_000);

/**
 * Conexões com o Redis (ioredis).
 *
 *  - `client`: conexão principal, para comandos. Tolerante: se o Redis estiver fora do ar a aplicação sobe do
 *    mesmo jeito, os comandos falham NA HORA (não ficam em fila esperando a conexão) e ela volta sozinha.
 *    Por isso a subida espera a primeira conexão por alguns segundos (`onModuleInit`).
 *  - conexão de assinatura (pub/sub): criada só quando alguém chama `subscribe`; refaz as assinaturas sozinha
 *    depois de uma queda.
 *
 * Toda chave e todo canal levam o prefixo `${REDIS_PREFIX}:` — use `key()`/`channel()`; nunca monte na mão.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);

  /** Prefixo do ambiente (REDIS_PREFIX), sem os dois-pontos. */
  readonly prefix: string;
  /** Conexão principal. As chaves passadas a ela já devem vir de `key()`. */
  readonly client: Redis;

  private subscriber: Redis | undefined;
  private readonly subscriptions = new Map<
    string,
    { listeners: Set<ChannelListener>; ready: Promise<void> }
  >();
  private closing = false;

  constructor(config: AppConfig) {
    this.prefix = config.env.REDIS_PREFIX;
    this.client = new Redis(config.env.REDIS_URL, {
      connectionName: `${this.prefix}-main`,
      connectTimeout: CONNECT_TIMEOUT_MS,
      commandTimeout: COMMAND_TIMEOUT_MS,
      // Sem conexão, o comando falha na hora: uma requisição não fica esperando o Redis voltar.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy,
    } satisfies RedisOptions);
    this.watch(this.client, 'principal');
  }

  /** Espera a primeira conexão (até o tempo limite). Se o Redis não responder, registra e segue. */
  async onModuleInit(): Promise<void> {
    if (!(await this.waitUntilReady(INITIAL_CONNECT_TIMEOUT_MS))) {
      this.logger.error(
        'Redis indisponível na subida. A aplicação segue no ar e continua tentando conectar.',
      );
    }
  }

  /** Espera a conexão principal ficar pronta. `false` se o tempo esgotar. */
  async waitUntilReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.client.status !== 'ready') {
      if (this.closing || Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return true;
  }

  /** Chave com o prefixo do ambiente: `key('cache', 'dashboard', id)` -> `octopus:cache:dashboard:<id>`. */
  key(...parts: string[]): string {
    return joinRedisKey(this.prefix, ...parts);
  }

  /** Canal (pub/sub) com o prefixo do ambiente. */
  channel(name: string): string {
    return joinRedisKey(this.prefix, name);
  }

  /** true se o Redis respondeu ao PING dentro do tempo limite. Nunca lança. */
  async ping(timeoutMs: number = DEFAULT_PING_TIMEOUT_MS): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const reply = await Promise.race([
        this.client.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('tempo esgotado')), timeoutMs);
        }),
      ]);
      return reply === 'PONG';
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Publica em um canal (o nome recebe o prefixo). Devolve quantas conexões receberam. */
  async publish(channel: string, message: string): Promise<number> {
    return this.client.publish(this.channel(channel), message);
  }

  /**
   * Assina um canal (o nome recebe o prefixo) na conexão de assinatura do processo. Resolve quando o Redis
   * confirma a assinatura e devolve a função que cancela ESTE ouvinte. Com o Redis fora do ar a Promise fica
   * pendente até ele voltar: quem precisa subir sem esperar não deve dar `await` (ver RealtimeBus).
   */
  async subscribe(channel: string, listener: ChannelListener): Promise<() => void> {
    const full = this.channel(channel);
    let entry = this.subscriptions.get(full);
    if (!entry) {
      const created = {
        listeners: new Set<ChannelListener>(),
        ready: this.subscriberConnection()
          .subscribe(full)
          .then(() => undefined),
      };
      // Se a assinatura falhar (conexão encerrada), o canal sai do mapa para uma próxima tentativa recomeçar.
      created.ready.catch(() => {
        if (this.subscriptions.get(full) === created) this.subscriptions.delete(full);
      });
      this.subscriptions.set(full, created);
      entry = created;
    }
    entry.listeners.add(listener);
    const unsubscribe = (): void => this.removeListener(full, listener);
    try {
      await entry.ready;
    } catch (error) {
      unsubscribe();
      throw error;
    }
    return unsubscribe;
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    this.subscriptions.clear();
    await Promise.all([this.close(this.subscriber), this.close(this.client)]);
    this.subscriber = undefined;
  }

  private removeListener(full: string, listener: ChannelListener): void {
    const entry = this.subscriptions.get(full);
    if (!entry?.listeners.delete(listener) || entry.listeners.size > 0) return;
    this.subscriptions.delete(full);
    if (this.closing || !this.subscriber) return;
    this.subscriber.unsubscribe(full).catch((error: unknown) => {
      this.logger.warn(`Falha ao cancelar a assinatura de ${full}: ${describe(error)}`);
    });
  }

  private subscriberConnection(): Redis {
    if (this.subscriber) return this.subscriber;
    const subscriber = this.client.duplicate({
      connectionName: `${this.prefix}-sub`,
      // A assinatura espera o Redis voltar em vez de falhar (o ioredis refaz as assinaturas ao reconectar).
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
      commandTimeout: undefined,
      autoResubscribe: true,
    });
    this.watch(subscriber, 'de assinatura');
    subscriber.on('message', (channel: string, message: string) => {
      const entry = this.subscriptions.get(channel);
      if (!entry) return;
      for (const listener of [...entry.listeners]) {
        try {
          listener(message);
        } catch (error) {
          this.logger.error(`Ouvinte do canal ${channel} lançou erro: ${describe(error)}`);
        }
      }
    });
    this.subscriber = subscriber;
    return subscriber;
  }

  /** Registra quedas e retornos uma única vez por ocorrência (o ioredis emite `error` a cada tentativa). */
  private watch(connection: Redis, label: string): void {
    let down = false;
    connection.on('error', (error: Error) => {
      if (down || this.closing) return;
      down = true;
      this.logger.error(`Redis (conexão ${label}) indisponível: ${describe(error)}. Tentando reconectar.`);
    });
    connection.on('ready', () => {
      if (down) this.logger.log(`Redis (conexão ${label}) reconectado.`);
      down = false;
    });
  }

  private async close(connection: Redis | undefined): Promise<void> {
    if (!connection || connection.status === 'end') return;
    if (connection.status !== 'ready') {
      connection.disconnect();
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        connection.quit(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('tempo esgotado')), QUIT_TIMEOUT_MS);
        }),
      ]);
    } catch {
      connection.disconnect();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}
