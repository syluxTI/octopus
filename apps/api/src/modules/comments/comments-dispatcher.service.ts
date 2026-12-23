import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { COMMENT_NETWORKS } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import { type ScheduledJobHandle, SchedulerService } from '../../worker/scheduler.service.js';
import { addSeconds, describeError } from '../publishing/publishing.utils.js';
import { collectableTargetsWhere, collectWindowStart } from './comments-eligibility.js';
import { CommentsTuning } from './comments.tuning.js';
import { replyRetryDelaySeconds } from './comments.utils.js';

export const COMMENTS_DISPATCH_JOB_NAME = 'comments.dispatch';
/** Trava da passada: uma por vez entre todos os processos, inclusive quando chamada fora do agendador. */
const PASS_LOCK = 'comments:dispatch';
const PASS_LOCK_MS = 60_000;

export interface CommentsDispatchPass {
  /** Coletas colocadas na fila. */
  targets: number;
  /** Respostas paradas em SENDING recolocadas na fila de envio. */
  replies: number;
}

interface DueTarget {
  id: string;
  workspaceId: string;
  nextCommentsAt: Date | null;
}

/**
 * AGENDADOR DOS COMENTÁRIOS (Onda 6): a cada `schedulerIntervalSeconds` coloca em `comentarios.coletar` as
 * entregas vencidas e recoloca em `comentarios.responder` as respostas aprovadas que ficaram paradas. Só existe
 * com COMMENTS_ENABLED e só roda no papel de worker (o `SchedulerService` garante uma instância por vez; a
 * passada ainda roda sob uma trava distribuída própria).
 *
 * COLETA — três passos por passada:
 *  1. INICIALIZA: entrega coletável (ver `collectableTargetsWhere`) que nunca foi coletada e está sem
 *     `nextCommentsAt` recebe `nextCommentsAt = agora`. É assim que uma entrega recém-publicada (ou recém
 *     identificada, ou de uma área que acabou de ligar a coleta, ou de uma conta que acabou de reconectar com a
 *     permissão) entra no ciclo — nenhum outro módulo precisa preencher a coluna.
 *  2. ENCERRA: entrega publicada há mais de COMMENTS_COLLECT_DAYS tem `nextCommentsAt` zerado.
 *  3. ENFILEIRA as coletáveis com `nextCommentsAt <= agora`, em lotes por ordem de vencimento. Como no
 *     agendador de métricas, UM UPDATE condicional ao prazo lido empurra `nextCommentsAt` para
 *     `agora + queueLeaseSeconds`, e só quem alterou a linha publica `{ targetId }`: a mesma coleta nunca entra
 *     duas vezes, e se a mensagem se perder a entrega vence de novo.
 *  Entrega de área com a coleta desligada, ou de conexão sem a permissão, fica como está: volta a ser
 *  enfileirada quando a condição mudar.
 *
 * RESPOSTAS PARADAS — comentário SENDING sem `replyExternalId` cuja última alteração é mais antiga que a espera
 * da tentativa (`replyRetryDelaySeconds`): nova tentativa depois de falha passageira, mensagem que se perdeu ou
 * worker que caiu no meio. O consumidor é quem garante que a resposta não sai duas vezes.
 */
@Injectable()
export class CommentsDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CommentsDispatcherService.name);
  private job: ScheduledJobHandle | undefined;
  private brokerDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly amqp: AmqpService,
    private readonly locks: LockService,
    private readonly scheduler: SchedulerService,
    private readonly tuning: CommentsTuning,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.COMMENTS_ENABLED) return;
    this.job = this.scheduler.registerJob({
      name: COMMENTS_DISPATCH_JOB_NAME,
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

  /** Uma passada. Não lança por falha do banco, do Redis ou da fila: registra e deixa o resto para a próxima. */
  async dispatchDue(): Promise<CommentsDispatchPass> {
    const pass: CommentsDispatchPass = { targets: 0, replies: 0 };
    if (!(await this.amqp.checkHealth())) {
      if (!this.brokerDown) {
        this.brokerDown = true;
        this.logger.error(
          'RabbitMQ indisponível: coletas de comentários e respostas aprovadas entram na fila quando ele voltar.',
        );
      }
      return pass;
    }
    if (this.brokerDown) {
      this.brokerDown = false;
      this.logger.log('RabbitMQ disponível de novo: retomando os comentários.');
    }

    try {
      await this.locks.withLock(
        PASS_LOCK,
        PASS_LOCK_MS,
        async () => {
          try {
            await this.dispatchTargets(pass);
          } catch (error) {
            this.logger.error(`Coleta de comentários: passada interrompida: ${describeError(error)}`);
          }
          try {
            await this.dispatchStuckReplies(pass);
          } catch (error) {
            this.logger.error(`Respostas a comentários: passada interrompida: ${describeError(error)}`);
          }
        },
        { autoExtend: true },
      );
    } catch (error) {
      this.logger.error(`Comentários: passada não iniciada: ${describeError(error)}`);
    }
    return pass;
  }

  // ── Coleta ────────────────────────────────────────────────────────────────
  private async dispatchTargets(pass: CommentsDispatchPass): Promise<void> {
    const collectDays = this.config.env.COMMENTS_COLLECT_DAYS;
    const started = this.tuning.now();
    const collectable = collectableTargetsWhere(started, collectDays);

    // 1. Inicializa quem nunca entrou no ciclo.
    await this.prisma.publicationTarget.updateMany({
      where: { ...collectable, nextCommentsAt: null, commentsAt: null },
      data: { nextCommentsAt: started },
    });
    // 2. Encerra quem saiu da janela.
    await this.prisma.publicationTarget.updateMany({
      where: {
        network: { in: [...COMMENT_NETWORKS] },
        nextCommentsAt: { not: null },
        OR: [{ publishedAt: { lt: collectWindowStart(started, collectDays) } }, { publishedAt: null }],
      },
      data: { nextCommentsAt: null },
    });

    // 3. Enfileira as vencidas.
    const take = Math.max(1, this.tuning.batchSize);
    for (let round = 0; round < this.tuning.maxBatchesPerTick; round += 1) {
      const now = this.tuning.now();
      const rows: DueTarget[] = await this.prisma.publicationTarget.findMany({
        where: { ...collectableTargetsWhere(now, collectDays), nextCommentsAt: { lte: now } },
        orderBy: [{ nextCommentsAt: 'asc' }, { id: 'asc' }],
        take,
        select: { id: true, workspaceId: true, nextCommentsAt: true },
      });
      if (rows.length === 0) return;
      await this.inChunks(rows, async (row) => {
        if (await this.dispatchTarget(row, now)) pass.targets += 1;
      });
      if (rows.length < take) return;
    }
  }

  /**
   * Empurra o prazo (condicional ao prazo lido) e publica a coleta. Devolve false quando outra passada já
   * cuidou desta entrega. Também usado por `POST /comments/sync`.
   */
  async dispatchTarget(row: DueTarget, now: Date): Promise<boolean> {
    const leaseUntil = addSeconds(now, this.tuning.queueLeaseSeconds);
    const { count } = await this.prisma.publicationTarget.updateMany({
      where: {
        id: row.id,
        workspaceId: row.workspaceId,
        status: 'PUBLISHED',
        nextCommentsAt: row.nextCommentsAt,
      },
      data: { nextCommentsAt: leaseUntil },
    });
    if (count === 0) return false;

    try {
      await this.amqp.publish(QUEUES.COMMENTS_COLLECT, { targetId: row.id });
      return true;
    } catch (error) {
      // Sem mensagem na fila: devolve o prazo para a próxima passada publicar de novo.
      await this.prisma.publicationTarget
        .updateMany({
          where: { id: row.id, workspaceId: row.workspaceId, nextCommentsAt: leaseUntil },
          data: { nextCommentsAt: row.nextCommentsAt },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  // ── Respostas paradas ─────────────────────────────────────────────────────
  private async dispatchStuckReplies(pass: CommentsDispatchPass): Promise<void> {
    // `updatedAt` é gravado com o relógio de verdade: a comparação também usa o relógio de verdade.
    const realNow = Date.now();
    const rows = await this.prisma.comment.findMany({
      where: {
        status: 'SENDING',
        replyExternalId: null,
        updatedAt: { lte: new Date(realNow - replyRetryDelaySeconds(1, this.tuning) * 1000) },
        workspace: { active: true },
      },
      orderBy: { updatedAt: 'asc' },
      take: Math.max(1, this.tuning.replySweepBatch),
      select: { id: true, workspaceId: true, attempts: true, updatedAt: true },
    });
    for (const row of rows) {
      const waitMs = replyRetryDelaySeconds(Math.max(1, row.attempts), this.tuning) * 1000;
      if (row.updatedAt.getTime() + waitMs > realNow) continue;
      // Marca a hora do reenfileiramento (condicional à hora lida): a próxima passada espera de novo.
      const { count } = await this.prisma.comment.updateMany({
        where: { id: row.id, workspaceId: row.workspaceId, status: 'SENDING', updatedAt: row.updatedAt },
        data: { updatedAt: new Date() },
      });
      if (count === 0) continue;
      await this.amqp.publish(QUEUES.COMMENTS_REPLY, { commentId: row.id });
      pass.replies += 1;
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
