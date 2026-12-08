import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { type AmqpConnectionManager, type ChannelWrapper, connect } from 'amqp-connection-manager';
import type { Channel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import { ZodError } from 'zod';
import { AppConfig } from '../../config/app-config.js';
import { parseQueueMessage, type QueueMessage } from './messages.js';
import { assertQueue, assertTopology, type QueueName, queueName, workExchange } from './topology.js';

/** Dados da entrega passados ao handler junto com a mensagem. */
export interface MessageContext {
  queue: QueueName;
  /** Identificador gerado na publicação (aparece nos logs dos dois lados). */
  messageId: string | undefined;
  /** true quando o RabbitMQ está entregando de novo (o consumidor anterior caiu antes de confirmar). */
  redelivered: boolean;
}

export type QueueHandler<Q extends QueueName> = (
  message: QueueMessage<Q>,
  context: MessageContext,
) => Promise<void>;

export interface ConsumeOptions {
  /** Mensagens processadas ao mesmo tempo por este consumidor (= prefetch). Padrão: 1. */
  concurrency?: number;
}

export interface ConsumerHandle {
  readonly queue: QueueName;
  /** Para de receber, espera os handlers em andamento (até o tempo limite) e fecha o canal. Idempotente. */
  stop(): Promise<void>;
}

/** A mensagem não foi aceita pelo RabbitMQ (sem conexão, sem confirmação a tempo ou sem fila de destino). */
export class AmqpPublishError extends Error {
  constructor(
    readonly queue: QueueName,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(`Não foi possível publicar na fila ${queue}: ${reason}`, options);
    this.name = 'AmqpPublishError';
  }
}

interface ConsumerState {
  queue: QueueName;
  concurrency: number;
  handler: (message: unknown, context: MessageContext) => Promise<void>;
  wrapper: ChannelWrapper;
  /** Canal bruto da conexão atual (cada reconexão cria outro). */
  channel: Channel | undefined;
  consumerTag: string | undefined;
  active: boolean;
  /**
   * Recém-registrado: o canal ainda está sendo aberto. Até este instante o consumidor não conta como "parado"
   * para a recuperação (senão um canal fechado pouco antes derrubaria a conexão no meio da abertura deste).
   */
  startingUntil: number;
  stopping: boolean;
  stopped: Promise<void> | undefined;
  inFlight: Set<Promise<void>>;
}

/**
 * RabbitMQ: publicação com confirmação e consumo com ack/fila morta, sobre amqp-connection-manager.
 *
 *  - TOLERANTE: a aplicação sobe com o RabbitMQ fora do ar; a conexão é refeita sozinha e, a cada reconexão, a
 *    topologia (topology.ts) é redeclarada e os consumidores voltam.
 *  - `publish` só resolve depois que o broker CONFIRMA a mensagem (persistente, roteada para uma fila).
 *  - `consume`: handler resolve -> ack. Handler lança ou mensagem inválida -> fila morta, sem recolocar na fila.
 *    A entrega é "pelo menos uma vez": se o processo cair no meio, a mensagem volta. O handler deve reler o
 *    estado no banco e ser idempotente.
 *  - Novas tentativas com espera NÃO são feitas aqui: o banco (`dueAt`) e o agendador cuidam disso.
 */
@Injectable()
export class AmqpService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AmqpService.name);
  private readonly url: string;
  private readonly connectionName: string;

  /** Prefixo do ambiente (AMQP_PREFIX). */
  readonly prefix: string;

  /** Tempos de espera (os testes encurtam; em produção valem os padrões). */
  readonly tuning = {
    /** Espera pela primeira conexão na subida antes de seguir sem ela. */
    initialConnectTimeoutMs: 3_000,
    /** Espera pela confirmação do broker em `publish`. */
    publishTimeoutMs: 5_000,
    /** Espera pelos handlers em andamento ao parar um consumidor. */
    shutdownTimeoutMs: 20_000,
    /** Intervalo entre tentativas de conexão. */
    reconnectSeconds: 3,
    heartbeatSeconds: 10,
    /** Espera antes de forçar uma reconexão quando um canal morre com a conexão de pé. */
    recoveryDelayMs: 5_000,
    /** Prazo para um consumidor recém-registrado abrir o canal antes de ser tratado como parado. */
    consumerStartGraceMs: 15_000,
  };

  private manager: AmqpConnectionManager | undefined;
  private publisher: ChannelWrapper | undefined;
  private publisherChannel: ConfirmChannel | undefined;
  private topologyReady = false;
  private closing = false;
  private connectionDown = false;
  private recoveryTimer: NodeJS.Timeout | undefined;
  private pendingSetups = 0;
  private destroyed: Promise<void> | undefined;
  private readonly consumers = new Set<ConsumerState>();
  /** Mensagens devolvidas pelo broker por não terem fila de destino (o `return` chega antes da confirmação). */
  private readonly returned = new Set<string>();

  constructor(config: AppConfig) {
    this.url = config.env.AMQP_URL;
    this.prefix = config.env.AMQP_PREFIX;
    this.connectionName = `${config.env.AMQP_PREFIX}-${config.role}`;
  }

  async onModuleInit(): Promise<void> {
    this.start();
    if (!(await this.waitUntilReady(this.tuning.initialConnectTimeoutMs))) {
      this.logger.error(
        'RabbitMQ indisponível na subida. A aplicação segue no ar e continua tentando conectar.',
      );
    }
  }

  /** true quando há conexão e a topologia foi declarada nela. Nunca lança. */
  checkHealth(): Promise<boolean> {
    return Promise.resolve(this.manager?.isConnected() === true && this.topologyReady);
  }

  /** Espera a conexão e a topologia ficarem prontas. `false` se o tempo esgotar. */
  async waitUntilReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!(await this.checkHealth())) {
      if (this.closing || Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return true;
  }

  /**
   * Publica na fila (pela exchange de trabalho). Valida a mensagem com o schema da fila, envia como persistente
   * e espera a confirmação do broker. Rejeita com `AmqpPublishError` se não houver confirmação a tempo.
   */
  async publish<Q extends QueueName>(queue: Q, message: QueueMessage<Q>): Promise<void> {
    const payload = parseQueueMessage(queue, message);
    if (this.closing) throw new AmqpPublishError(queue, 'a aplicação está encerrando');
    const { publisher } = this.start();
    const messageId = randomUUID();
    try {
      await publisher.publish(workExchange(this.prefix), queue, Buffer.from(JSON.stringify(payload)), {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
        messageId,
        timestamp: Math.floor(Date.now() / 1000),
        timeout: this.tuning.publishTimeoutMs,
      });
    } catch (error) {
      this.returned.delete(messageId);
      const reason = describe(error) === 'timeout' ? 'sem confirmação do RabbitMQ a tempo' : describe(error);
      throw new AmqpPublishError(queue, reason, { cause: error });
    }
    if (this.returned.delete(messageId)) throw new AmqpPublishError(queue, 'nenhuma fila recebeu a mensagem');
  }

  /**
   * Consome a fila com até `concurrency` mensagens ao mesmo tempo. Não espera a conexão: se o RabbitMQ estiver
   * fora do ar, o consumo começa quando ele voltar. Handler resolve -> ack; handler lança ou mensagem inválida
   * -> fila morta.
   */
  consume<Q extends QueueName>(
    queue: Q,
    handler: QueueHandler<Q>,
    options: ConsumeOptions = {},
  ): ConsumerHandle {
    const concurrency = options.concurrency ?? 1;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1_000) {
      throw new Error(`Concorrência inválida para a fila ${queue}: ${String(concurrency)}`);
    }
    if (this.closing) throw new Error('AmqpService encerrado: não é possível consumir');
    const { manager } = this.start();

    const state: ConsumerState = {
      queue,
      concurrency,
      handler: handler as ConsumerState['handler'],
      wrapper: undefined as unknown as ChannelWrapper,
      channel: undefined,
      consumerTag: undefined,
      active: false,
      startingUntil: Date.now() + this.tuning.consumerStartGraceMs,
      stopping: false,
      stopped: undefined,
      inFlight: new Set(),
    };
    state.wrapper = manager.createChannel({
      name: `consumidor:${queue}`,
      confirm: false,
      setup: (channel: Channel) => this.setupConsumer(state, channel),
    });
    state.wrapper.on('error', (error) => {
      this.logger.error(`Falha ao preparar o consumidor da fila ${queue}: ${describe(error)}`);
      this.scheduleRecovery();
    });
    this.consumers.add(state);

    return { queue, stop: () => this.stopConsumer(state) };
  }

  onModuleDestroy(): Promise<void> {
    this.destroyed ??= this.shutdown();
    return this.destroyed;
  }

  private async shutdown(): Promise<void> {
    // Os consumidores param primeiro: handlers em andamento ainda podem publicar enquanto terminam.
    await Promise.all([...this.consumers].map((consumer) => this.stopConsumer(consumer)));
    this.closing = true;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    const { manager } = this;
    if (!manager) return;
    // Se a conexão estiver no meio de uma tentativa, `close()` do gerenciador só resolve ao fim dela.
    await Promise.race([
      manager.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 5_000).unref()),
    ]);
    this.topologyReady = false;
  }

  // ── Conexão ────────────────────────────────────────────────────────────────

  private start(): { manager: AmqpConnectionManager; publisher: ChannelWrapper } {
    if (this.manager && this.publisher) return { manager: this.manager, publisher: this.publisher };

    const manager = connect([this.url], {
      heartbeatIntervalInSeconds: this.tuning.heartbeatSeconds,
      reconnectTimeInSeconds: this.tuning.reconnectSeconds,
      connectionOptions: { timeout: 5_000, clientProperties: { connection_name: this.connectionName } },
    });
    manager.on('connect', () => {
      this.logger.log(this.connectionDown ? 'RabbitMQ reconectado.' : 'RabbitMQ conectado.');
      this.connectionDown = false;
    });
    manager.on('connectFailed', ({ err }) => {
      if (this.connectionDown || this.closing) return;
      this.connectionDown = true;
      this.logger.error(`RabbitMQ indisponível: ${describe(err)}. Tentando reconectar.`);
    });
    manager.on('disconnect', ({ err }) => {
      this.topologyReady = false;
      this.publisherChannel = undefined;
      if (this.closing || this.connectionDown) return;
      this.connectionDown = true;
      this.logger.error(`Conexão com o RabbitMQ perdida: ${describe(err)}. Tentando reconectar.`);
    });
    manager.on('blocked', ({ reason }) => {
      this.logger.warn(`RabbitMQ bloqueou as publicações (alarme de recursos): ${reason}`);
    });
    manager.on('unblocked', () => this.logger.log('RabbitMQ liberou as publicações.'));
    manager.on('error', (error) => this.logger.error(`Erro na conexão com o RabbitMQ: ${describe(error)}`));

    const publisher = manager.createChannel({
      name: 'publicador',
      confirm: true,
      setup: (channel: ConfirmChannel) => this.setupPublisher(channel),
    });
    publisher.on('error', (error) => {
      this.logger.error(`Falha ao declarar a topologia do RabbitMQ: ${describe(error)}`);
      this.scheduleRecovery();
    });

    this.manager = manager;
    this.publisher = publisher;
    return { manager, publisher };
  }

  /** Roda a cada (re)conexão: declara a topologia inteira no canal de publicação. */
  private async setupPublisher(channel: ConfirmChannel): Promise<void> {
    this.pendingSetups += 1;
    try {
      await this.declareOnPublisher(channel);
    } finally {
      this.pendingSetups -= 1;
    }
  }

  private async declareOnPublisher(channel: ConfirmChannel): Promise<void> {
    this.topologyReady = false;
    this.publisherChannel = channel;
    this.guardChannel(channel, 'publicador', () => {
      if (this.publisherChannel !== channel) return;
      this.publisherChannel = undefined;
      this.topologyReady = false;
    });
    channel.on('return', (message) => {
      const messageId: unknown = message.properties.messageId;
      if (typeof messageId !== 'string') return;
      if (this.returned.size > 1_000) this.returned.clear();
      this.returned.add(messageId);
      this.logger.error(
        `Mensagem ${messageId} devolvida pelo RabbitMQ: sem fila para "${message.fields.routingKey}".`,
      );
    });
    await assertTopology(channel, this.prefix);
    if (this.publisherChannel === channel) this.topologyReady = true;
  }

  /** Roda a cada (re)conexão: garante a fila e (re)inicia o consumo no canal novo. */
  private async setupConsumer(state: ConsumerState, channel: Channel): Promise<void> {
    if (state.stopping) return;
    this.pendingSetups += 1;
    try {
      await this.startConsuming(state, channel);
    } finally {
      this.pendingSetups -= 1;
      // A primeira abertura terminou (bem ou mal): daqui em diante, consumidor inativo é caso de recuperação.
      state.startingUntil = 0;
    }
  }

  private async startConsuming(state: ConsumerState, channel: Channel): Promise<void> {
    state.channel = channel;
    state.active = false;
    state.consumerTag = undefined;
    this.guardChannel(channel, `consumidor:${state.queue}`, () => {
      if (state.channel !== channel) return;
      state.channel = undefined;
      state.active = false;
    });
    // O consumidor não depende da ordem em que os canais são preparados: declara a própria fila.
    await assertQueue(channel, this.prefix, state.queue);
    await channel.prefetch(state.concurrency);
    if (state.stopping) return;
    const reply = await channel.consume(
      queueName(this.prefix, state.queue),
      (message) => this.onDelivery(state, channel, message),
      { noAck: false },
    );
    state.consumerTag = reply.consumerTag;
    state.active = true;
    if (state.stopping) await channel.cancel(reply.consumerTag).catch(() => undefined);
  }

  /**
   * Todo canal bruto precisa de um ouvinte de `error` (sem ele o amqplib lança) e de `close`: quando um canal
   * morre com a conexão de pé (erro de canal), só uma reconexão o recria.
   */
  private guardChannel(channel: Channel, label: string, onClose: () => void): void {
    channel.on('error', (error) => {
      this.logger.error(`Erro no canal ${label} do RabbitMQ: ${describe(error)}`);
    });
    channel.once('close', () => {
      onClose();
      this.scheduleRecovery();
    });
  }

  private scheduleRecovery(): void {
    if (this.closing || this.recoveryTimer) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined;
      if (this.pendingSetups > 0 || this.hasStartingConsumers()) {
        // Uma reconexão está preparando os canais agora, ou um consumidor acabou de ser registrado e ainda
        // está abrindo o canal: confere de novo depois.
        this.scheduleRecovery();
        return;
      }
      if (!this.needsRecovery()) return;
      this.logger.warn('Canal do RabbitMQ fechado com a conexão de pé: forçando reconexão.');
      this.manager?.reconnect();
    }, this.tuning.recoveryDelayMs);
    this.recoveryTimer.unref();
  }

  private hasStartingConsumers(): boolean {
    const now = Date.now();
    for (const consumer of this.consumers) {
      if (!consumer.stopping && !consumer.active && now < consumer.startingUntil) return true;
    }
    return false;
  }

  private needsRecovery(): boolean {
    if (this.closing || !this.manager?.isConnected()) return false;
    if (!this.topologyReady) return true;
    for (const consumer of this.consumers) {
      if (!consumer.stopping && !consumer.active) return true;
    }
    return false;
  }

  // ── Consumo ────────────────────────────────────────────────────────────────

  private onDelivery(state: ConsumerState, channel: Channel, message: ConsumeMessage | null): void {
    if (message === null) {
      // O broker cancelou o consumidor (fila apagada, por exemplo): a reconexão redeclara tudo.
      state.active = false;
      if (!state.stopping) {
        this.logger.warn(`Consumidor da fila ${state.queue} cancelado pelo RabbitMQ.`);
        this.scheduleRecovery();
      }
      return;
    }
    if (state.stopping) {
      // Chegou depois do pedido de parada: devolve para outro consumidor.
      this.settle(state, channel, message, 'requeue');
      return;
    }
    const task = this.process(state, channel, message).finally(() => state.inFlight.delete(task));
    state.inFlight.add(task);
  }

  private async process(state: ConsumerState, channel: Channel, message: ConsumeMessage): Promise<void> {
    const messageId: unknown = message.properties.messageId;
    const context: MessageContext = {
      queue: state.queue,
      messageId: typeof messageId === 'string' ? messageId : undefined,
      redelivered: message.fields.redelivered,
    };
    const label = `fila ${state.queue}, mensagem ${context.messageId ?? '(sem id)'}`;

    let payload: unknown;
    try {
      payload = parseQueueMessage(state.queue, JSON.parse(message.content.toString('utf8')));
    } catch (error) {
      this.logger.error(`Mensagem inválida enviada para a fila morta (${label}): ${describe(error)}`);
      this.settle(state, channel, message, 'dead');
      return;
    }

    try {
      await state.handler(payload, context);
    } catch (error) {
      this.logger.error(
        `Handler falhou; mensagem enviada para a fila morta (${label}): ${describe(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      this.settle(state, channel, message, 'dead');
      return;
    }
    this.settle(state, channel, message, 'ack');
  }

  /** Confirma no MESMO canal que entregou. Se ele já fechou, o broker reentrega a mensagem sozinho. */
  private settle(
    state: ConsumerState,
    channel: Channel,
    message: ConsumeMessage,
    outcome: 'ack' | 'dead' | 'requeue',
  ): void {
    try {
      if (outcome === 'ack') channel.ack(message);
      else channel.nack(message, false, outcome === 'requeue');
    } catch {
      this.logger.warn(
        `Canal fechado antes da confirmação (fila ${state.queue}): o RabbitMQ vai entregar a mensagem de novo.`,
      );
    }
  }

  private stopConsumer(state: ConsumerState): Promise<void> {
    state.stopped ??= this.doStopConsumer(state);
    return state.stopped;
  }

  private async doStopConsumer(state: ConsumerState): Promise<void> {
    state.stopping = true;
    state.active = false;
    // 1) Para de receber.
    if (state.channel && state.consumerTag) {
      await state.channel.cancel(state.consumerTag).catch(() => undefined);
    }
    // 2) Espera os handlers em andamento, até o tempo limite.
    if (state.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      const finished = await Promise.race([
        Promise.allSettled([...state.inFlight]).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), this.tuning.shutdownTimeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (!finished) {
        this.logger.warn(
          `Consumidor da fila ${state.queue} encerrado com ${state.inFlight.size} mensagem(ns) em andamento: ` +
            'serão entregues de novo.',
        );
      }
    }
    // 3) Fecha o canal (mensagens sem confirmação voltam para a fila).
    this.consumers.delete(state);
    await state.wrapper.close().catch(() => undefined);
  }
}

function describe(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues.map((issue) => `${issue.path.join('.') || '(raiz)'}: ${issue.message}`).join('; ');
  }
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' ? error : 'erro desconhecido';
}
