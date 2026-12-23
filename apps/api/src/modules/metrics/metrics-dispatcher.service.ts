import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { TargetStatus } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import { type ScheduledJobHandle, SchedulerService } from '../../worker/scheduler.service.js';
import { addSeconds, describeError } from '../publishing/publishing.utils.js';
import { profileHoldKey } from './metrics.keys.js';
import { MetricsTuning } from './metrics.tuning.js';
import { appDayDate } from './metrics.utils.js';

export const METRICS_DISPATCH_JOB_NAME = 'metrics.dispatch';
/** Entregas que a coleta visita: publicadas (números) e rascunhos do TikTok (acompanhamento até virar post). */
const COLLECTABLE_STATUSES = ['PUBLISHED', 'DRAFT_SENT'] as const satisfies readonly TargetStatus[];
/** Trava da passada dos perfis: a marca de cada perfil no Redis é "ler e depois gravar", e não pode ter duas passadas. */
const PROFILE_PASS_LOCK = 'metrics:dispatch:profiles';
const PROFILE_PASS_LOCK_MS = 60_000;

export interface MetricsDispatchPass {
  /** Coletas de entregas colocadas na fila. */
  targets: number;
  /** Medições de perfis colocadas na fila. */
  profiles: number;
}

interface DueTarget {
  id: string;
  workspaceId: string;
  nextMetricsAt: Date | null;
}

/**
 * AGENDADOR DA COLETA DE MÉTRICAS (RF-03, RF-05, RF-06): a cada `schedulerIntervalSeconds` coloca em
 * `metricas.coletar` o que está vencido. Só existe com METRICS_ENABLED e só roda no papel de worker (o
 * `SchedulerService` cuida disso e garante uma instância por vez).
 *
 * ENTREGAS — PUBLISHED (e DRAFT_SENT, cujo "coletar" é acompanhar o rascunho do TikTok até virar post) com
 * `nextMetricsAt <= agora`, das áreas ATIVAS, em lotes por ordem de vencimento. Para
 * cada uma, UM UPDATE condicional ao `nextMetricsAt` lido empurra o prazo para `agora + queueLeaseSeconds`; só
 * quem alterou a linha publica `{ kind: 'target', id }`. Duas passadas (ou dois processos) nunca enfileiram a
 * mesma coleta duas vezes, e o prazo serve de garantia: se a mensagem se perder, a entrega vence de novo. Sem
 * RabbitMQ nada se perde — o prazo é devolvido e a próxima passada tenta outra vez.
 *
 * PERFIS — não há coluna de "próxima medição": está vencido o perfil conectado (conta e perfil ACTIVE) que não
 * tem linha de HOJE (dia de Brasília) em `ProfileMetricDaily`, ou cuja linha de hoje tem mais de
 * `profileRefreshSeconds`. Perfil recém-conectado não tem linha nenhuma: é medido na primeira passada. Para não
 * enfileirar o mesmo perfil a cada passada enquanto a medição não chega, uma marca no Redis
 * (`profileLeaseSeconds`) segura o perfil; a coleta troca essa marca pela espera certa quando a rede falha.
 * A passada dos perfis roda sob uma trava própria: duas passadas ao mesmo tempo (em qualquer processo) nunca
 * enfileiram o mesmo perfil duas vezes — a segunda simplesmente não percorre os perfis.
 */
@Injectable()
export class MetricsDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsDispatcherService.name);
  private job: ScheduledJobHandle | undefined;
  private brokerDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly amqp: AmqpService,
    private readonly cache: CacheService,
    private readonly locks: LockService,
    private readonly scheduler: SchedulerService,
    private readonly tuning: MetricsTuning,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.METRICS_ENABLED) return;
    this.job = this.scheduler.registerJob({
      name: METRICS_DISPATCH_JOB_NAME,
      intervalSeconds: this.tuning.schedulerIntervalSeconds,
      lockTtlSeconds: 30,
      run: async () => {
        await this.dispatchDue();
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
    this.job = undefined;
  }

  /** Uma passada. Não lança por falha do banco ou da fila: registra e deixa o resto para a próxima. */
  async dispatchDue(): Promise<MetricsDispatchPass> {
    const pass: MetricsDispatchPass = { targets: 0, profiles: 0 };
    if (!(await this.amqp.checkHealth())) {
      if (!this.brokerDown) {
        this.brokerDown = true;
        this.logger.error(
          'RabbitMQ indisponível: as coletas vencidas continuam no banco e entram na fila quando ele voltar.',
        );
      }
      return pass;
    }
    if (this.brokerDown) {
      this.brokerDown = false;
      this.logger.log('RabbitMQ disponível de novo: retomando a coleta de métricas.');
    }

    try {
      await this.dispatchTargets(pass);
    } catch (error) {
      this.logger.error(`Coleta de métricas das entregas: passada interrompida: ${describeError(error)}`);
    }
    try {
      await this.locks.withLock(PROFILE_PASS_LOCK, PROFILE_PASS_LOCK_MS, () => this.dispatchProfiles(pass), {
        autoExtend: true,
      });
    } catch (error) {
      this.logger.error(`Coleta de métricas dos perfis: passada interrompida: ${describeError(error)}`);
    }
    return pass;
  }

  // ── Entregas ──────────────────────────────────────────────────────────────
  private async dispatchTargets(pass: MetricsDispatchPass): Promise<void> {
    const take = Math.max(1, this.tuning.batchSize);
    for (let round = 0; round < this.tuning.maxBatchesPerTick; round += 1) {
      const now = this.tuning.now();
      // Job do sistema: percorre todas as áreas ATIVAS (o filtro de área aqui é "a área está ativa").
      const rows: DueTarget[] = await this.prisma.publicationTarget.findMany({
        where: {
          status: { in: [...COLLECTABLE_STATUSES] },
          nextMetricsAt: { lte: now },
          publication: { workspace: { active: true } },
        },
        orderBy: [{ nextMetricsAt: 'asc' }, { id: 'asc' }],
        take,
        select: { id: true, workspaceId: true, nextMetricsAt: true },
      });
      if (rows.length === 0) return;

      await this.inChunks(rows, async (row) => {
        if (await this.dispatchTarget(row, now)) pass.targets += 1;
      });
      if (rows.length < take) return;
    }
  }

  private async dispatchTarget(row: DueTarget, now: Date): Promise<boolean> {
    const leaseUntil = addSeconds(now, this.tuning.queueLeaseSeconds);
    // Condicional ao prazo LIDO: se outra passada já empurrou (ou a coleta já gravou o próximo horário), nenhuma
    // linha muda e esta passada não publica nada.
    const { count } = await this.prisma.publicationTarget.updateMany({
      where: {
        id: row.id,
        workspaceId: row.workspaceId,
        status: { in: [...COLLECTABLE_STATUSES] },
        nextMetricsAt: row.nextMetricsAt,
      },
      data: { nextMetricsAt: leaseUntil },
    });
    if (count === 0) return false;

    try {
      await this.amqp.publish(QUEUES.METRICS_COLLECT, { kind: 'target', id: row.id });
      return true;
    } catch (error) {
      // Sem mensagem na fila: devolve o prazo para a próxima passada publicar de novo.
      await this.prisma.publicationTarget
        .updateMany({
          where: { id: row.id, workspaceId: row.workspaceId, nextMetricsAt: leaseUntil },
          data: { nextMetricsAt: row.nextMetricsAt },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  // ── Perfis ────────────────────────────────────────────────────────────────
  private async dispatchProfiles(pass: MetricsDispatchPass): Promise<void> {
    const take = Math.max(1, this.tuning.batchSize);
    let cursor: string | undefined;
    for (let round = 0; round < this.tuning.maxBatchesPerTick; round += 1) {
      const now = this.tuning.now();
      const rows = await this.prisma.profile.findMany({
        where: {
          ...(cursor ? { id: { gt: cursor } } : {}),
          status: 'ACTIVE',
          removedAt: null,
          socialAccount: { status: 'ACTIVE' },
          workspace: { active: true },
          // Vencido = sem medição recente HOJE (dia de Brasília).
          metrics: {
            none: {
              date: appDayDate(now),
              collectedAt: { gt: addSeconds(now, -this.tuning.profileRefreshSeconds) },
            },
          },
        },
        orderBy: { id: 'asc' },
        take,
        select: { id: true },
      });
      if (rows.length === 0) return;

      await this.inChunks(rows, async (row) => {
        if (await this.dispatchProfile(row.id, now)) pass.profiles += 1;
      });
      if (rows.length < take) return;
      cursor = rows.at(-1)?.id;
    }
  }

  private async dispatchProfile(profileId: string, now: Date): Promise<boolean> {
    const key = profileHoldKey(profileId);
    // Já na fila, ou esperando o prazo de uma falha: fica para depois.
    if ((await this.cache.getJson<unknown>(key)) !== null) return false;
    await this.cache.setJson(key, now.toISOString(), Math.max(1, this.tuning.profileLeaseSeconds));
    try {
      await this.amqp.publish(QUEUES.METRICS_COLLECT, { kind: 'profile', id: profileId });
      return true;
    } catch (error) {
      await this.cache.del(key);
      throw error;
    }
  }

  /** Processa o lote em grupos de `dispatchConcurrency`; a primeira falha interrompe a passada. */
  private async inChunks<T>(rows: readonly T[], run: (row: T) => Promise<void>): Promise<void> {
    const step = Math.max(1, this.tuning.dispatchConcurrency);
    for (let index = 0; index < rows.length; index += step) {
      const results = await Promise.allSettled(rows.slice(index, index + step).map((row) => run(row)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  }
}
