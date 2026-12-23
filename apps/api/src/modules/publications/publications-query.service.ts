import { Injectable } from '@nestjs/common';
import {
  appDayRange,
  buildPaginated,
  type PublicationBatchResponse,
  type PublicationDetail,
  type PublicationListQuery,
  type PublicationListResponse,
} from '@octopus/shared';
import { AppException } from '../../common/app-exception.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  addToCounts,
  emptyCounts,
  emptyMetrics,
  orderDestinations,
  publicationDetailSelect,
  type PublicationSummary,
  publicationViewSelect,
  toPublicationDetailDto,
  toPublicationDto,
} from './publication-view.js';

export const PUBLICATION_NOT_FOUND_MESSAGE = 'Publicação não encontrada.';

/** Leituras das abas Publicar (acompanhar um lote) e Biblioteca (listar e detalhar), sempre na área ativa. */
@Injectable()
export class PublicationsQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /** RF-22/RF-24: mais recentes primeiro. `from`/`to` são dias de Brasília, inclusive, pela data de criação. */
  async list(query: PublicationListQuery, workspaceId: string): Promise<PublicationListResponse> {
    const createdAt: Prisma.DateTimeFilter = {};
    if (query.from) createdAt.gte = appDayRange(query.from).start;
    if (query.to) createdAt.lt = appDayRange(query.to).end;

    const where: Prisma.PublicationWhereInput = {
      workspaceId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.mediaAssetId ? { mediaAssetId: query.mediaAssetId } : {}),
      ...(query.from || query.to ? { createdAt } : {}),
      // Destino e perfil juntos valem para a MESMA entrega ("publicado neste perfil, neste destino").
      ...(query.destination || query.profileId
        ? {
            targets: {
              some: {
                ...(query.destination ? { destination: query.destination } : {}),
                ...(query.profileId ? { profileId: query.profileId } : {}),
              },
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { baseText: { contains: query.search, mode: 'insensitive' } },
              { mediaAsset: { is: { originalName: { contains: query.search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.publication.findMany({
        where,
        select: publicationViewSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.publication.count({ where }),
    ]);
    const summaries = await this.summarize(
      rows.map((row) => row.id),
      workspaceId,
    );
    const items = rows.map((row) => toPublicationDto(row, summaries.get(row.id) ?? emptySummary()));
    return buildPaginated(items, total, query.page, query.pageSize);
  }

  async get(id: string, workspaceId: string): Promise<PublicationDetail> {
    const row = await this.prisma.publication.findFirst({
      where: { id, workspaceId },
      select: publicationDetailSelect,
    });
    if (!row) throw new AppException('NOT_FOUND', 404, PUBLICATION_NOT_FOUND_MESSAGE);
    return toPublicationDetailDto(row);
  }

  /** Acompanhamento de um lote: as publicações criadas juntas, na ordem em que foram criadas. */
  async batch(batchId: string, workspaceId: string): Promise<PublicationBatchResponse> {
    const rows = await this.prisma.publication.findMany({
      where: { batchId, workspaceId },
      select: publicationDetailSelect,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (rows.length === 0) throw new AppException('NOT_FOUND', 404, 'Lote de publicações não encontrado.');
    return { batchId, publications: rows.map(toPublicationDetailDto) };
  }

  /** Detalhe de várias publicações da área, na ordem dos ids recebidos. */
  async details(ids: readonly string[], workspaceId: string): Promise<PublicationDetail[]> {
    const rows = await this.prisma.publication.findMany({
      where: { id: { in: [...ids] }, workspaceId },
      select: publicationDetailSelect,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [toPublicationDetailDto(row)] : [];
    });
  }

  /**
   * Contadores por grupo, destinos e métricas somadas das publicações de UMA página, em duas consultas agregadas
   * (nada de consulta por linha).
   */
  private async summarize(
    publicationIds: readonly string[],
    workspaceId: string,
  ): Promise<Map<string, PublicationSummary>> {
    const summaries = new Map<string, PublicationSummary>();
    if (publicationIds.length === 0) return summaries;
    const where: Prisma.PublicationTargetWhereInput = {
      workspaceId,
      publicationId: { in: [...publicationIds] },
    };

    const [groups, totals] = await Promise.all([
      this.prisma.publicationTarget.groupBy({
        by: ['publicationId', 'status', 'destination'],
        where,
        _count: { _all: true },
      }),
      this.prisma.publicationTarget.groupBy({
        by: ['publicationId'],
        where,
        _sum: { views: true, likes: true, comments: true, shares: true, saves: true },
        _max: { metricsAt: true },
      }),
    ]);

    const summaryOf = (publicationId: string): PublicationSummary => {
      let summary = summaries.get(publicationId);
      if (!summary) {
        summary = emptySummary();
        summaries.set(publicationId, summary);
      }
      return summary;
    };
    for (const group of groups) {
      const summary = summaryOf(group.publicationId);
      addToCounts(summary.counts, group.status, group._count._all);
      summary.destinations.push(group.destination);
    }
    for (const total of totals) {
      // `_sum` já devolve null quando nenhuma entrega tem aquele número.
      summaryOf(total.publicationId).metrics = {
        views: total._sum.views,
        likes: total._sum.likes,
        comments: total._sum.comments,
        shares: total._sum.shares,
        saves: total._sum.saves,
        updatedAt: total._max.metricsAt?.toISOString() ?? null,
      };
    }
    for (const summary of summaries.values()) summary.destinations = orderDestinations(summary.destinations);
    return summaries;
  }
}

function emptySummary(): PublicationSummary {
  return { counts: emptyCounts(), destinations: [], metrics: emptyMetrics() };
}
