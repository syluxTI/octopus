import { Injectable, Logger } from '@nestjs/common';
import type { Destination, Network } from '@octopus/shared';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import type { DraftPostCandidate } from '../../providers/publish/draft-tracking.js';
import { AuditService } from '../audit/audit.service.js';
import { FIRST_METRICS_DELAY_SECONDS } from '../publications/publication-state.js';
import { PublicationStateService } from '../publications/publication-state.service.js';
import { AUDIT_TARGET_PUBLISHED } from '../publishing/publish-worker.service.js';
import { addSeconds, describeError, safeErrorCode, safeErrorMessage } from '../publishing/publishing.utils.js';
import { MetricsNotifierService } from './metrics-notifier.service.js';

/** O mínimo de uma entrega em rascunho para mudar a situação dela. */
export interface DraftTarget {
  id: string;
  workspaceId: string;
  publicationId: string;
  profileId: string;
  destination: Destination;
  network: Network;
  /** Identificador do envio (`publish_id`). */
  externalId: string | null;
}

/** Por onde o post do rascunho foi identificado. */
export type DraftIdentification = 'status' | 'webhook' | 'video_list';

/** Tolerância entre a duração do vídeo enviado e a do post da lista (o TikTok informa em segundos inteiros). */
const DURATION_TOLERANCE_SECONDS = 2;

/**
 * RASCUNHO DO TIKTOK QUE VIROU POST (decisão D15; docs/integracoes.md §8.11) — o ponto único que passa a entrega
 * de DRAFT_SENT a PUBLISHED, usado pelos três caminhos de identificação: a consulta de situação e a lista de vídeos
 * (coleta de métricas) e o webhook (modules/webhooks). Como a transição é condicional a DRAFT_SENT, os caminhos
 * podem chegar juntos ou repetidos: só o primeiro altera; os demais não fazem nada.
 */
@Injectable()
export class DraftPromotionService {
  private readonly logger = new Logger(DraftPromotionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly publicationState: PublicationStateService,
    private readonly notifier: MetricsNotifierService,
  ) {}

  /**
   * DRAFT_SENT → PUBLISHED: `publishedAt`, id público, link e a primeira coleta de métricas marcada; auditado e
   * avisado à tela. `false` = a entrega não estava mais em rascunho (repetição ou corrida): nada mudou.
   */
  async promote(
    target: DraftTarget,
    post: { externalId: string; permalink: string | null; publishedAt?: Date | null },
    now: Date,
    source: DraftIdentification,
  ): Promise<boolean> {
    const externalId = post.externalId.slice(0, 255);
    const permalink =
      typeof post.permalink === 'string' && post.permalink.length > 0 ? post.permalink.slice(0, 2_000) : null;
    // A data real do post, quando a rede informa (lista de vídeos); nunca no futuro.
    const publishedAt =
      post.publishedAt && post.publishedAt.getTime() <= now.getTime() ? post.publishedAt : now;
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.publicationTarget.updateMany({
        where: { id: target.id, workspaceId: target.workspaceId, status: 'DRAFT_SENT' },
        data: {
          status: 'PUBLISHED',
          publishedAt,
          externalId,
          permalink,
          nextMetricsAt: addSeconds(now, FIRST_METRICS_DELAY_SECONDS),
          errorKind: null,
          errorCode: null,
          errorMessage: null,
        },
      });
      if (count === 0) return false;
      await this.audit.record(
        {
          action: AUDIT_TARGET_PUBLISHED,
          userId: null,
          workspaceId: target.workspaceId,
          entity: 'publication_target',
          entityId: target.id,
          meta: {
            publicationId: target.publicationId,
            profileId: target.profileId,
            destination: target.destination,
            network: target.network,
            fromDraft: true,
            identifiedBy: source,
            draftId: target.externalId,
            externalId,
            permalink,
          },
        },
        tx,
      );
      return true;
    });
    if (!changed) return false;
    await this.afterChange(target, 'PUBLISHED', now);
    return true;
  }

  /**
   * O TikTok informou FAILED depois de o rascunho ser entregue. DECISÃO: a entrega continua DRAFT_SENT — o Octopus
   * entregou, e o que falhou foi a conclusão no aplicativo — com o motivo gravado (sem `errorKind`, que marcaria
   * erro de envio) e o acompanhamento encerrado.
   */
  async markFailed(target: DraftTarget, failure: { code: string; message: string }, now: Date): Promise<boolean> {
    const reason = safeErrorMessage(failure.message, [], 'motivo não informado');
    const { count } = await this.prisma.publicationTarget.updateMany({
      where: { id: target.id, workspaceId: target.workspaceId, status: 'DRAFT_SENT' },
      data: {
        nextMetricsAt: null,
        errorCode: safeErrorCode(failure.code),
        errorMessage: safeErrorMessage(
          `O TikTok informou que o rascunho não foi publicado: ${reason.replace(/\.$/, '')}.`,
        ),
      },
    });
    if (count === 0) return false;
    this.logger.log(`Entrega ${target.id}: o TikTok informou falha no rascunho (${failure.code}).`);
    await this.afterChange(target, 'DRAFT_SENT', now);
    return true;
  }

  /**
   * RESERVA PELA LISTA DE VÍDEOS — casa o rascunho CONCLUÍDO (a rede informou `PUBLISH_COMPLETE`, sem id) com um
   * vídeo público da conta. Conservador: em qualquer dúvida devolve null e a entrega continua em rascunho.
   *  1. só vídeos postados DEPOIS do envio do rascunho e que ainda não pertencem a nenhuma entrega da conta;
   *  2. precisa sobrar EXATAMENTE um vídeo;
   *  3. este precisa ser o ÚNICO rascunho pendente da conta (em qualquer área de trabalho) enviado antes desse
   *     vídeo — com dois rascunhos na janela não dá para saber de qual é o post;
   *  4. se a rede informou a duração, ela precisa bater com a do vídeo enviado (±2 s): um post manual feito no
   *     meio do caminho não é confundido com o do rascunho.
   */
  async matchFromVideoList(
    target: DraftTarget,
    sentAt: Date,
    candidates: readonly DraftPostCandidate[],
  ): Promise<DraftPostCandidate | null> {
    const recent = candidates.filter((video) => video.createdAt.getTime() >= sentAt.getTime());
    if (recent.length === 0) return null;

    const profile = await this.prisma.profile.findUnique({
      where: { id: target.profileId },
      select: { externalId: true },
    });
    if (!profile) return null;
    // A mesma conta do TikTok pode estar conectada em mais de uma área de trabalho.
    const sameAccount = { network: target.network, externalId: profile.externalId } as const;

    const taken = await this.prisma.publicationTarget.findMany({
      where: { profile: sameAccount, externalId: { in: recent.map((video) => video.id) } },
      select: { externalId: true },
    });
    const takenIds = new Set(taken.map((row) => row.externalId));
    const free = recent.filter((video) => !takenIds.has(video.id));
    const [video] = free;
    if (!video || free.length !== 1) {
      if (free.length > 1) {
        this.logger.log(
          `Entrega ${target.id}: ${free.length} vídeos novos na conta depois do rascunho; sem como saber qual é o post.`,
        );
      }
      return null;
    }

    const otherDrafts = await this.prisma.publicationTarget.count({
      where: {
        id: { not: target.id },
        status: 'DRAFT_SENT',
        profile: sameAccount,
        finishedAt: { lte: video.createdAt },
      },
    });
    if (otherDrafts > 0) {
      this.logger.log(
        `Entrega ${target.id}: há outro rascunho pendente na mesma conta; o post não foi casado pela lista.`,
      );
      return null;
    }

    if (video.durationSeconds !== null) {
      const media = await this.prisma.publicationTarget.findUnique({
        where: { id: target.id },
        select: { publication: { select: { mediaAsset: { select: { durationMs: true } } } } },
      });
      const durationMs = media?.publication.mediaAsset?.durationMs ?? null;
      if (
        typeof durationMs === 'number' &&
        Math.abs(durationMs / 1000 - video.durationSeconds) > DURATION_TOLERANCE_SECONDS
      ) {
        this.logger.log(`Entrega ${target.id}: o vídeo novo da conta tem outra duração; não foi casado.`);
        return null;
      }
    }
    return video;
  }

  /** Avisa a tela, recalcula a publicação e derruba o cache do Dashboard. Nunca lança. */
  private async afterChange(target: DraftTarget, status: 'PUBLISHED' | 'DRAFT_SENT', now: Date): Promise<void> {
    try {
      await this.publicationState.notifyTarget(
        {
          id: target.id,
          workspaceId: target.workspaceId,
          publicationId: target.publicationId,
          profileId: target.profileId,
          destination: target.destination,
          status,
        },
        now,
      );
      await this.publicationState.recompute(target.publicationId);
    } catch (error) {
      this.logger.error(
        `Publicação ${target.publicationId}: situação geral não recalculada: ${describeError(error)}`,
      );
    }
    this.notifier.notify(target.workspaceId);
  }
}
