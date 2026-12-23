import { Injectable } from '@nestjs/common';
import type { Destination, PublicationStatus, TargetStatus } from '@octopus/shared';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { derivePublicationState } from './publication-state.js';

export interface RecomputeResult {
  publicationId: string;
  workspaceId: string;
  status: PublicationStatus;
  /** Algo mudou na publicação (situação, contadores ou datas): a tela foi avisada. */
  changed: boolean;
}

export interface TargetNotice {
  id: string;
  workspaceId: string;
  publicationId: string;
  profileId: string;
  destination: Destination;
  status: TargetStatus;
}

/**
 * Mantém a situação geral e os contadores de uma publicação coerentes com as entregas, e avisa a tela.
 * Pertence à coordenação; usado pela API (criar, cancelar, reenviar) e pelo worker (resultado de cada entrega).
 */
@Injectable()
export class PublicationStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: RealtimeBus,
  ) {}

  /**
   * Recalcula a publicação a partir das entregas. Chame DEPOIS de confirmar (commit) a mudança nas entregas —
   * fora da transação que as alterou.
   *
   * A linha da publicação é travada antes da leitura das entregas: dois consumidores que terminam ao mesmo tempo
   * recalculam um depois do outro, e o último sempre enxerga as duas entregas já gravadas.
   * Devolve null se a publicação não existe.
   */
  async recompute(publicationId: string, now: Date = new Date()): Promise<RecomputeResult | null> {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM publications WHERE id = ${publicationId}::uuid FOR UPDATE`;
      if (locked.length === 0) return null;

      const current = await tx.publication.findUniqueOrThrow({
        where: { id: publicationId },
        select: {
          workspaceId: true,
          mode: true,
          status: true,
          targetsTotal: true,
          targetsPublished: true,
          targetsFailed: true,
          firstPublishedAt: true,
          finishedAt: true,
        },
      });
      const targets = await tx.publicationTarget.findMany({
        where: { publicationId },
        select: { status: true, queuedAt: true, publishedAt: true },
      });
      const next = derivePublicationState(current.mode, targets);
      // Ao terminar, guarda o momento; se voltar a andar (reenvio), limpa.
      const finishedAt = next.finished ? (current.finishedAt ?? now) : null;

      const changed =
        current.status !== next.status ||
        current.targetsTotal !== next.targetsTotal ||
        current.targetsPublished !== next.targetsPublished ||
        current.targetsFailed !== next.targetsFailed ||
        !sameInstant(current.firstPublishedAt, next.firstPublishedAt) ||
        !sameInstant(current.finishedAt, finishedAt);

      if (changed) {
        await tx.publication.update({
          where: { id: publicationId },
          data: {
            status: next.status,
            targetsTotal: next.targetsTotal,
            targetsPublished: next.targetsPublished,
            targetsFailed: next.targetsFailed,
            firstPublishedAt: next.firstPublishedAt,
            finishedAt,
          },
        });
      }
      return { publicationId, workspaceId: current.workspaceId, status: next.status, changed };
    });

    if (result?.changed) {
      await this.bus.publish({
        type: 'publication.updated',
        workspaceId: result.workspaceId,
        at: now.toISOString(),
        publicationId,
      });
    }
    return result;
  }

  /** Recalcula várias publicações (ids repetidos são ignorados). */
  async recomputeMany(publicationIds: readonly string[], now: Date = new Date()): Promise<void> {
    for (const id of new Set(publicationIds)) await this.recompute(id, now);
  }

  /** Avisa a tela de que uma entrega mudou de situação (evento `target.updated`). Nunca lança. */
  async notifyTarget(target: TargetNotice, now: Date = new Date()): Promise<void> {
    await this.bus.publish({
      type: 'target.updated',
      workspaceId: target.workspaceId,
      at: now.toISOString(),
      publicationId: target.publicationId,
      targetId: target.id,
      profileId: target.profileId,
      destination: target.destination,
      status: target.status,
    });
  }
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}
