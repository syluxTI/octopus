import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { NETWORKS, type Destination, type Network, type TargetStatus } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { PUBLISH_QUEUE_BY_NETWORK } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { type ScheduledJobHandle, SchedulerService } from '../../worker/scheduler.service.js';
import { DISPATCHABLE_TARGET_STATUSES } from '../publications/publication-state.js';
import { PublicationStateService } from '../publications/publication-state.service.js';
import { PublishingTuning } from './publishing.tuning.js';
import { addSeconds, describeError } from './publishing.utils.js';

export const DISPATCH_JOB_NAME = 'publishing.dispatch';

interface DueRow {
  id: string;
  workspaceId: string;
  publicationId: string;
  profileId: string;
  destination: Destination;
  status: TargetStatus;
}

interface NetworkPass {
  /** Mensagens publicadas na fila da rede. */
  dispatched: number;
  /** Publicações com entrega que mudou de situação (para recalcular). */
  publications: Set<string>;
}

/**
 * AGENDADOR DAS ENTREGAS (RF-13, RNF-03, RNF-05): a cada SCHEDULER_INTERVAL_SECONDS, pega as entregas vencidas
 * (`dueAt <= agora`, situações de DISPATCHABLE_TARGET_STATUSES) das áreas de trabalho ATIVAS, passa cada uma para
 * QUEUED e publica `{ targetId }` na fila da rede.
 *
 *  - Uma só regra cobre publicar agora, agendadas, novas tentativas, liberação de limite, conferência pendente,
 *    mensagem perdida e consumidor que caiu: tudo é "entrega com o prazo vencido".
 *  - Cada rede tem a sua passada, em paralelo e em lotes por ordem de vencimento: um lote enorme de uma rede não
 *    atrasa as outras. A fila de cada rede tem um teto de entregas esperando consumidor.
 *  - Primeiro o banco (UPDATE condicional), depois a mensagem: o consumidor nunca recebe uma entrega que ainda não
 *    está QUEUED. Se o RabbitMQ estiver fora do ar nada se perde — a entrega fica com o prazo vencido e a próxima
 *    passada publica de novo.
 *  - Área desativada: as entregas ficam paradas onde estão e voltam a andar quando a área for reativada.
 */
@Injectable()
export class PublishDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PublishDispatcherService.name);
  private job: ScheduledJobHandle | undefined;
  private brokerDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly amqp: AmqpService,
    private readonly scheduler: SchedulerService,
    private readonly state: PublicationStateService,
    private readonly tuning: PublishingTuning,
  ) {}

  onModuleInit(): void {
    this.job = this.scheduler.registerJob({
      name: DISPATCH_JOB_NAME,
      intervalSeconds: this.tuning.schedulerIntervalSeconds ?? this.config.env.SCHEDULER_INTERVAL_SECONDS,
      lockTtlSeconds: 30,
      run: async () => {
        await this.dispatchDue();
      },
    });
  }

  /** Para de colocar entregas na fila antes de os consumidores encerrarem. */
  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
    this.job = undefined;
  }

  /**
   * Uma passada: coloca na fila as entregas vencidas de todas as redes. Devolve quantas mensagens publicou.
   * Não lança por falha de uma rede: registra e segue com as outras.
   */
  async dispatchDue(): Promise<number> {
    if (!(await this.amqp.checkHealth())) {
      if (!this.brokerDown) {
        this.brokerDown = true;
        this.logger.error(
          'RabbitMQ indisponível: as entregas vencidas continuam no banco e entram na fila quando ele voltar.',
        );
      }
      return 0;
    }
    if (this.brokerDown) {
      this.brokerDown = false;
      this.logger.log('RabbitMQ disponível de novo: retomando a fila de publicação.');
    }

    const passes = await Promise.all(NETWORKS.map((network) => this.dispatchNetwork(network)));
    return passes.reduce((total, count) => total + count, 0);
  }

  private async dispatchNetwork(network: Network): Promise<number> {
    const pass: NetworkPass = { dispatched: 0, publications: new Set() };
    try {
      for (let round = 0; round < this.tuning.maxBatchesPerTick; round += 1) {
        const now = new Date();
        // Entregas já na fila, com o prazo do consumidor ainda correndo.
        const waiting = await this.prisma.publicationTarget.count({
          where: { network, status: 'QUEUED', dueAt: { gt: now } },
        });
        const room = this.tuning.maxQueuedPerNetwork - waiting;
        if (room <= 0) break;
        const take = Math.max(1, Math.min(this.tuning.batchSize, room));

        // Job do sistema: percorre todas as áreas ATIVAS (o filtro de área aqui é "a área está ativa").
        const rows: DueRow[] = await this.prisma.publicationTarget.findMany({
          where: {
            network,
            status: { in: [...DISPATCHABLE_TARGET_STATUSES] },
            dueAt: { lte: now },
            publication: { workspace: { active: true } },
          },
          orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
          take,
          select: {
            id: true,
            workspaceId: true,
            publicationId: true,
            profileId: true,
            destination: true,
            status: true,
          },
        });
        if (rows.length === 0) break;

        const step = Math.max(1, this.tuning.dispatchConcurrency);
        for (let index = 0; index < rows.length; index += step) {
          const results = await Promise.allSettled(
            rows.slice(index, index + step).map((row) => this.dispatchOne(network, row, pass)),
          );
          const failed = results.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
        }
        if (rows.length < take) break;
      }
    } catch (error) {
      // RabbitMQ ou banco falhou no meio: o que ficou para trás continua vencido e sai na próxima passada.
      this.logger.error(`Fila de publicação (${network}): passada interrompida: ${describeError(error)}`);
    }
    await this.recompute(pass.publications);
    return pass.dispatched;
  }

  private async dispatchOne(network: Network, row: DueRow, pass: NetworkPass): Promise<void> {
    const now = new Date();
    const leaseUntil = addSeconds(now, this.tuning.queueLeaseSeconds);
    const firstTime = row.status === 'SCHEDULED' || row.status === 'WAITING_LIMIT';
    // Condicional pela situação lida E pelo prazo vencido: se o consumidor renovou o prazo, ou a API cancelou,
    // nenhuma linha muda e a entrega é deixada em paz.
    const { count } = await this.prisma.publicationTarget.updateMany({
      where: { id: row.id, workspaceId: row.workspaceId, status: row.status, dueAt: { lte: now } },
      data: { status: 'QUEUED', dueAt: leaseUntil, ...(firstTime ? { queuedAt: now } : {}) },
    });
    if (count === 0) return;

    if (row.status !== 'QUEUED') {
      pass.publications.add(row.publicationId);
      await this.state.notifyTarget(
        {
          id: row.id,
          workspaceId: row.workspaceId,
          publicationId: row.publicationId,
          profileId: row.profileId,
          destination: row.destination,
          status: 'QUEUED',
        },
        now,
      );
    }

    try {
      await this.amqp.publish(PUBLISH_QUEUE_BY_NETWORK[network], { targetId: row.id });
      pass.dispatched += 1;
    } catch (error) {
      // Sem mensagem na fila: devolve o prazo para a próxima passada publicar de novo, sem esperar o prazo inteiro.
      await this.prisma.publicationTarget
        .updateMany({
          where: { id: row.id, workspaceId: row.workspaceId, status: 'QUEUED', dueAt: leaseUntil },
          data: { dueAt: now },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  private async recompute(publicationIds: ReadonlySet<string>): Promise<void> {
    for (const publicationId of publicationIds) {
      try {
        await this.state.recompute(publicationId);
      } catch (error) {
        this.logger.error(
          `Publicação ${publicationId}: situação geral não recalculada: ${describeError(error)}`,
        );
      }
    }
  }
}
