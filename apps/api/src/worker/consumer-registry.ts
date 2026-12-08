import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { AmqpService, type ConsumerHandle, type QueueHandler } from '../infra/amqp/amqp.service.js';
import { isPublishQueue, type QueueName } from '../infra/amqp/topology.js';

export interface RegisterConsumerOptions {
  /**
   * Mensagens processadas ao mesmo tempo. Padrão: PUBLISH_CONCURRENCY nas filas `publicar.*` e 1 nas demais.
   */
  concurrency?: number;
}

interface Registration {
  queue: QueueName;
  handler: QueueHandler<QueueName>;
  concurrency: number;
  handle: ConsumerHandle | undefined;
}

/**
 * Registro dos consumidores das filas. Os módulos de funcionalidade chamam `register` (no `onModuleInit`); os
 * consumidores só são iniciados no bootstrap da aplicação e SÓ quando `config.runsWorker` — em um processo só
 * de API o registro é guardado e nada é consumido.
 *
 * Regras do handler (ver AmqpService): resolver = mensagem concluída (ack); lançar = fila morta. Falha
 * passageira NÃO deve lançar: grave a nova tentativa no banco (`dueAt`) e resolva.
 */
@Injectable()
export class ConsumerRegistry implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ConsumerRegistry.name);
  private readonly registrations = new Map<QueueName, Registration>();
  private started = false;
  private destroyed = false;

  constructor(
    private readonly config: AppConfig,
    private readonly amqp: AmqpService,
  ) {}

  /** Um handler por fila. Registrar depois do bootstrap inicia o consumidor na hora (se `runsWorker`). */
  register<Q extends QueueName>(
    queue: Q,
    handler: QueueHandler<Q>,
    options: RegisterConsumerOptions = {},
  ): void {
    if (this.registrations.has(queue)) throw new Error(`A fila ${queue} já tem um consumidor registrado`);
    const concurrency =
      options.concurrency ?? (isPublishQueue(queue) ? this.config.env.PUBLISH_CONCURRENCY : 1);
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(`Concorrência inválida para a fila ${queue}: ${String(concurrency)}`);
    }
    const registration: Registration = {
      queue,
      handler,
      concurrency,
      handle: undefined,
    };
    this.registrations.set(queue, registration);
    if (this.started) this.startConsumer(registration);
  }

  /** Filas com consumidor registrado (diagnóstico e testes). */
  get registeredQueues(): QueueName[] {
    return [...this.registrations.keys()];
  }

  /** Filas cujo consumidor foi iniciado neste processo. */
  get activeQueues(): QueueName[] {
    return [...this.registrations.values()].filter((item) => item.handle).map((item) => item.queue);
  }

  onApplicationBootstrap(): void {
    if (!this.config.runsWorker || this.destroyed) return;
    this.started = true;
    for (const registration of this.registrations.values()) this.startConsumer(registration);
    if (this.registrations.size > 0) {
      const summary = [...this.registrations.values()].map((item) => `${item.queue} (x${item.concurrency})`);
      this.logger.log(`Consumidores iniciados: ${summary.join(', ')}`);
    }
  }

  /** Para de receber e espera os handlers em andamento (até o tempo limite do AmqpService). */
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.started = false;
    const handles = [...this.registrations.values()].flatMap((item) => (item.handle ? [item.handle] : []));
    for (const registration of this.registrations.values()) registration.handle = undefined;
    await Promise.all(handles.map((handle) => handle.stop()));
  }

  private startConsumer(registration: Registration): void {
    if (registration.handle) return;
    registration.handle = this.amqp.consume(registration.queue, registration.handler, {
      concurrency: registration.concurrency,
    });
  }
}
