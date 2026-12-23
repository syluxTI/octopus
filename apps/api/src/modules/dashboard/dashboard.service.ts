import { Injectable } from '@nestjs/common';
import {
  APP_TIMEZONE,
  appDay,
  appDayRange,
  DASHBOARD_CACHE_SECONDS,
  type DashboardQuery,
  type DashboardSummary,
  dashboardSummarySchema,
  type DashboardTimeseries,
  dashboardTimeseriesSchema,
  type DashboardTopVideos,
  dashboardTopVideosSchema,
  daysBetween,
  type Destination,
  DESTINATION_NETWORK,
  type DestinationBreakdown,
  DESTINATIONS,
  type MetricTotals,
  type Period,
  PROFILE_KIND_DESTINATIONS,
  TARGET_STATUS_GROUP,
  type TargetStatus,
  type TopVideosQuery,
} from '@octopus/shared';
import type { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { unavailableMetrics } from '../../providers/metrics/metrics-catalog.js';
import { mediaThumbnailUrl } from '../media/media-access.js';
import { dashboardCacheKey, type DashboardCacheRoute, dashboardCacheVersion } from './dashboard-cache.js';
import { previousPeriod, resolvePeriod, trendStart } from './dashboard.utils.js';

/** Os filtros de uma consulta, já com a área de trabalho e os períodos resolvidos. */
interface Scope {
  workspaceId: string;
  destination: Destination | undefined;
  blockId: string | undefined;
  profileId: string | undefined;
  period: Period;
  previous: Period;
}

interface Counts {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  engagements: number;
}

interface SumRow {
  views: bigint;
  likes: bigint;
  comments: bigint;
  shares: bigint;
  saves: bigint;
}

const emptyCounts = (): Counts => ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0, engagements: 0 });

function toCounts(row: SumRow): Counts {
  const likes = Number(row.likes);
  const comments = Number(row.comments);
  const shares = Number(row.shares);
  const saves = Number(row.saves);
  return {
    views: Number(row.views),
    likes,
    comments,
    shares,
    saves,
    engagements: likes + comments + shares + saves,
  };
}

function addCounts(total: Counts, part: Counts): Counts {
  return {
    views: total.views + part.views,
    likes: total.likes + part.likes,
    comments: total.comments + part.comments,
    shares: total.shares + part.shares,
    saves: total.saves + part.saves,
    engagements: total.engagements + part.engagements,
  };
}

// ── SQL (sempre parametrizado: os valores entram por `Prisma.sql`, nunca por concatenação) ──────────────────────
/** Ganhos somados de `target_metrics_daily` (apelido `m`). */
const METRIC_SUMS = Prisma.sql`
  COALESCE(SUM(m."viewsDelta"), 0)::bigint AS views,
  COALESCE(SUM(m."likesDelta"), 0)::bigint AS likes,
  COALESCE(SUM(m."commentsDelta"), 0)::bigint AS comments,
  COALESCE(SUM(m."sharesDelta"), 0)::bigint AS shares,
  COALESCE(SUM(m."savesDelta"), 0)::bigint AS saves`;

/** Perfis do bloco, sempre DENTRO da área: bloco de outra área não casa com nada. */
function blockProfiles(scope: Scope): Prisma.Sql {
  return Prisma.sql`(SELECT p.id FROM profiles p
    WHERE p."workspaceId" = ${scope.workspaceId}::uuid AND p."blockId" = ${scope.blockId}::uuid)`;
}

/** Linhas de `target_metrics_daily` (apelido `m`) da área, entre dois dias, dentro dos filtros. */
function metricWhere(scope: Scope, from: string, to: string): Prisma.Sql {
  const conditions = [
    Prisma.sql`m."workspaceId" = ${scope.workspaceId}::uuid`,
    Prisma.sql`m.date BETWEEN ${from}::date AND ${to}::date`,
  ];
  if (scope.destination) conditions.push(Prisma.sql`m.destination = ${scope.destination}::"Destination"`);
  if (scope.profileId) conditions.push(Prisma.sql`m."profileId" = ${scope.profileId}::uuid`);
  if (scope.blockId) conditions.push(Prisma.sql`m."profileId" IN ${blockProfiles(scope)}`);
  return Prisma.join(conditions, ' AND ');
}

/**
 * Linhas de `profile_metrics_daily` (apelido `f`) da área, entre dois dias. Seguidores são do PERFIL: o filtro de
 * destino vira "perfis daquela rede".
 */
function followerWhere(scope: Scope, from: string, to: string): Prisma.Sql {
  const conditions = [
    Prisma.sql`f."workspaceId" = ${scope.workspaceId}::uuid`,
    Prisma.sql`f.date BETWEEN ${from}::date AND ${to}::date`,
  ];
  if (scope.profileId) conditions.push(Prisma.sql`f."profileId" = ${scope.profileId}::uuid`);
  if (scope.destination || scope.blockId) {
    const profiles = [Prisma.sql`p."workspaceId" = ${scope.workspaceId}::uuid`];
    if (scope.destination) {
      profiles.push(Prisma.sql`p.network = ${DESTINATION_NETWORK[scope.destination]}::"Network"`);
    }
    if (scope.blockId) profiles.push(Prisma.sql`p."blockId" = ${scope.blockId}::uuid`);
    conditions.push(
      Prisma.sql`f."profileId" IN (SELECT p.id FROM profiles p WHERE ${Prisma.join(profiles, ' AND ')})`,
    );
  }
  return Prisma.join(conditions, ' AND ');
}

/** Entregas (`publication_targets`, apelido `t`) da área com `column` em [start, end), dentro dos filtros. */
function targetWhere(scope: Scope, column: 'publishedAt' | 'createdAt', start: Date, end: Date): Prisma.Sql {
  const instant = column === 'publishedAt' ? Prisma.sql`t."publishedAt"` : Prisma.sql`t."createdAt"`;
  const conditions = [
    Prisma.sql`t."workspaceId" = ${scope.workspaceId}::uuid`,
    Prisma.sql`${instant} >= ${start}::timestamptz`,
    Prisma.sql`${instant} < ${end}::timestamptz`,
  ];
  if (column === 'publishedAt') conditions.push(Prisma.sql`t.status = 'PUBLISHED'`);
  if (scope.destination) conditions.push(Prisma.sql`t.destination = ${scope.destination}::"Destination"`);
  if (scope.profileId) conditions.push(Prisma.sql`t."profileId" = ${scope.profileId}::uuid`);
  if (scope.blockId) conditions.push(Prisma.sql`t."profileId" IN ${blockProfiles(scope)}`);
  return Prisma.join(conditions, ' AND ');
}

/** Início do primeiro dia e fim do último dia do período, em UTC. */
function instants(period: Period): { start: Date; end: Date } {
  return { start: appDayRange(period.from).start, end: appDayRange(period.to).end };
}

function latest(...dates: (Date | null | undefined)[]): Date | null {
  let max: Date | null = null;
  for (const date of dates) if (date && (!max || date > max)) max = date;
  return max;
}

/**
 * CONSULTAS DO DASHBOARD (RF-01 a RF-06) — contrato em packages/shared/src/contracts/dashboard.ts.
 *
 *  - Sempre dentro da área de trabalho ativa: todo SQL filtra por `workspaceId`, inclusive os subselects de bloco.
 *    `blockId`/`profileId` de outra área não casam com nada e a resposta sai zerada (mesmo padrão dos filtros da
 *    listagem de publicações): não se confirma a existência de dados de outro cliente.
 *  - Agregado no banco: cada consulta devolve poucas linhas (por destino, por dia ou por vídeo), qualquer que
 *    seja o tamanho do período. Nenhuma linha de métrica é carregada na memória.
 *  - Os números são GANHOS no período (soma dos ganhos diários), em dias de Brasília. Entregas e vídeos
 *    "publicados no período" usam `publishedAt` convertido para o dia de Brasília.
 *  - "Vídeo" = publicação (um vídeo enviado com um clique), a mesma unidade de `top-videos`.
 *  - Cache por área + filtros por DASHBOARD_CACHE_SECONDS, derrubado pela coleta (`dashboard-cache.ts`).
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  summary(query: DashboardQuery, workspaceId: string): Promise<DashboardSummary> {
    const scope = this.scopeOf(query, workspaceId);
    return this.cached(scope, 'summary', [], dashboardSummarySchema, () => this.loadSummary(scope));
  }

  timeseries(query: DashboardQuery, workspaceId: string): Promise<DashboardTimeseries> {
    const scope = this.scopeOf(query, workspaceId);
    return this.cached(scope, 'timeseries', [], dashboardTimeseriesSchema, () => this.loadTimeseries(scope));
  }

  topVideos(query: TopVideosQuery, workspaceId: string): Promise<DashboardTopVideos> {
    const scope = this.scopeOf(query, workspaceId);
    return this.cached(scope, 'top-videos', [query.sort, query.limit], dashboardTopVideosSchema, () =>
      this.loadTopVideos(scope, query.sort, query.limit),
    );
  }

  // ── Resumo ────────────────────────────────────────────────────────────────
  private async loadSummary(scope: Scope): Promise<DashboardSummary> {
    const { period, previous } = scope;
    const now = instants(period);
    const before = instants(previous);
    const trendFrom = trendStart(period);
    // O período anterior termina onde o atual começa: uma consulta cobre os dois e separa pela coluna `current`.
    // (GROUP BY pela posição: a mesma expressão com parâmetro, repetida, não é "a mesma" para o PostgreSQL.)
    const isCurrentDay = Prisma.sql`(m.date >= ${period.from}::date)`;
    const isCurrentInstant = Prisma.sql`(t."publishedAt" >= ${now.start}::timestamptz)`;

    const [metricRows, trendRows, followerRows, deliveryRows, videoRows, statusRows, profileGroups] =
      await Promise.all([
        this.prisma.$queryRaw<(SumRow & { destination: Destination; current: boolean; collectedAt: Date })[]>`
          SELECT m.destination::text AS destination, ${isCurrentDay} AS current, ${METRIC_SUMS},
                 MAX(m."collectedAt") AS "collectedAt"
          FROM target_metrics_daily m
          WHERE ${metricWhere(scope, previous.from, period.to)}
          GROUP BY 1, 2`,
        this.prisma.$queryRaw<{ destination: Destination; day: string; views: bigint }[]>`
          SELECT m.destination::text AS destination, to_char(m.date, 'YYYY-MM-DD') AS day,
                 COALESCE(SUM(m."viewsDelta"), 0)::bigint AS views
          FROM target_metrics_daily m
          WHERE ${metricWhere(scope, trendFrom, period.to)}
          GROUP BY m.destination, m.date`,
        this.prisma.$queryRaw<{ current: boolean; gained: bigint; collectedAt: Date }[]>`
          SELECT (f.date >= ${period.from}::date) AS current,
                 COALESCE(SUM(f."followersDelta"), 0)::bigint AS gained,
                 MAX(f."collectedAt") AS "collectedAt"
          FROM profile_metrics_daily f
          WHERE ${followerWhere(scope, previous.from, period.to)}
          GROUP BY 1`,
        this.prisma.$queryRaw<{ destination: Destination; current: boolean; deliveries: number }[]>`
          SELECT t.destination::text AS destination, ${isCurrentInstant} AS current, COUNT(*)::int AS deliveries
          FROM publication_targets t
          WHERE ${targetWhere(scope, 'publishedAt', before.start, now.end)}
          GROUP BY 1, 2`,
        this.prisma.$queryRaw<{ current: boolean; videos: number }[]>`
          SELECT ${isCurrentInstant} AS current, COUNT(DISTINCT t."publicationId")::int AS videos
          FROM publication_targets t
          WHERE ${targetWhere(scope, 'publishedAt', before.start, now.end)}
          GROUP BY 1`,
        this.prisma.$queryRaw<{ status: TargetStatus; count: number }[]>`
          SELECT t.status::text AS status, COUNT(*)::int AS count
          FROM publication_targets t
          WHERE ${targetWhere(scope, 'createdAt', now.start, now.end)}
          GROUP BY t.status`,
        // Perfis conectados (não removidos, com conta), dentro dos filtros de bloco e perfil.
        this.prisma.profile.groupBy({
          by: ['kind'],
          where: {
            workspaceId: scope.workspaceId,
            removedAt: null,
            socialAccountId: { not: null },
            ...(scope.blockId ? { blockId: scope.blockId } : {}),
            ...(scope.profileId ? { id: scope.profileId } : {}),
          },
          _count: { _all: true },
        }),
      ]);

    const destinations: readonly Destination[] = scope.destination ? [scope.destination] : DESTINATIONS;
    const trendDays = daysBetween(trendFrom, period.to);
    const trendOf = new Map(trendRows.map((row) => [`${row.destination}:${row.day}`, Number(row.views)]));

    const byDestination: DestinationBreakdown[] = destinations.map((destination) => {
      const metrics = metricRows.find((row) => row.destination === destination && row.current);
      const delivered = deliveryRows.find((row) => row.destination === destination && row.current);
      const profiles = profileGroups
        .filter((group) => PROFILE_KIND_DESTINATIONS[group.kind].includes(destination))
        .reduce((total, group) => total + group._count._all, 0);
      return {
        destination,
        ...(metrics ? toCounts(metrics) : emptyCounts()),
        deliveries: delivered?.deliveries ?? 0,
        profiles,
        trend: trendDays.map((day) => trendOf.get(`${destination}:${day}`) ?? 0),
      };
    });

    const totalsOf = (current: boolean): MetricTotals => {
      const counts = metricRows
        .filter((row) => row.current === current)
        .reduce((total, row) => addCounts(total, toCounts(row)), emptyCounts());
      return {
        ...counts,
        followersGained: Number(followerRows.find((row) => row.current === current)?.gained ?? 0),
        deliveries: deliveryRows
          .filter((row) => row.current === current)
          .reduce((total, row) => total + row.deliveries, 0),
        videos: videoRows.find((row) => row.current === current)?.videos ?? 0,
      };
    };

    const deliveryStatus = { total: 0, published: 0, failed: 0, queue: 0, other: 0 };
    for (const row of statusRows) {
      deliveryStatus.total += row.count;
      const group = TARGET_STATUS_GROUP[row.status];
      if (group === 'PUBLISHED') deliveryStatus.published += row.count;
      else if (group === 'ERROR') deliveryStatus.failed += row.count;
      else if (group === 'QUEUE') deliveryStatus.queue += row.count;
      else deliveryStatus.other += row.count;
    }

    const updatedAt = latest(
      ...metricRows.filter((row) => row.current).map((row) => row.collectedAt),
      ...followerRows.filter((row) => row.current).map((row) => row.collectedAt),
    );

    return {
      period,
      previousPeriod: previous,
      totals: totalsOf(true),
      previous: totalsOf(false),
      byDestination,
      deliveryStatus,
      unavailable: unavailableMetrics(scope.destination),
      updatedAt: updatedAt ? updatedAt.toISOString() : null,
    };
  }

  // ── Evolução diária ───────────────────────────────────────────────────────
  private async loadTimeseries(scope: Scope): Promise<DashboardTimeseries> {
    const { period } = scope;
    const { start, end } = instants(period);
    const publishedDay = Prisma.sql`to_char((t."publishedAt" AT TIME ZONE ${APP_TIMEZONE}::text)::date, 'YYYY-MM-DD')`;

    const [metricRows, followerRows, deliveryRows] = await Promise.all([
      this.prisma.$queryRaw<(SumRow & { day: string })[]>`
        SELECT to_char(m.date, 'YYYY-MM-DD') AS day, ${METRIC_SUMS}
        FROM target_metrics_daily m
        WHERE ${metricWhere(scope, period.from, period.to)}
        GROUP BY m.date`,
      this.prisma.$queryRaw<{ day: string; gained: bigint }[]>`
        SELECT to_char(f.date, 'YYYY-MM-DD') AS day, COALESCE(SUM(f."followersDelta"), 0)::bigint AS gained
        FROM profile_metrics_daily f
        WHERE ${followerWhere(scope, period.from, period.to)}
        GROUP BY f.date`,
      this.prisma.$queryRaw<{ day: string; deliveries: number }[]>`
        SELECT ${publishedDay} AS day, COUNT(*)::int AS deliveries
        FROM publication_targets t
        WHERE ${targetWhere(scope, 'publishedAt', start, end)}
        GROUP BY 1`,
    ]);

    const metricsOf = new Map(metricRows.map((row) => [row.day, toCounts(row)]));
    const followersOf = new Map(followerRows.map((row) => [row.day, Number(row.gained)]));
    const deliveriesOf = new Map(deliveryRows.map((row) => [row.day, row.deliveries]));
    return {
      period,
      // Um item por dia, sem buracos: dia sem coleta ou sem publicação sai zerado.
      days: daysBetween(period.from, period.to).map((date) => ({
        date,
        ...(metricsOf.get(date) ?? emptyCounts()),
        followersGained: followersOf.get(date) ?? 0,
        deliveries: deliveriesOf.get(date) ?? 0,
      })),
    };
  }

  // ── Melhores vídeos ───────────────────────────────────────────────────────
  private async loadTopVideos(
    scope: Scope,
    sort: TopVideosQuery['sort'],
    limit: number,
  ): Promise<DashboardTopVideos> {
    const { period } = scope;
    // A coluna de ordenação sai de uma lista fixa; o valor do cliente só escolhe entre as duas.
    const order = sort === 'engagements' ? Prisma.sql`x.engagements` : Prisma.sql`x.views`;
    const rows = await this.prisma.$queryRaw<
      (SumRow & { publicationId: string; bestDestination: Destination | null })[]
    >`
      WITH gains AS (
        SELECT t."publicationId" AS "publicationId", m.destination AS destination, ${METRIC_SUMS}
        FROM target_metrics_daily m
        JOIN publication_targets t ON t.id = m."targetId"
        WHERE ${metricWhere(scope, period.from, period.to)}
        GROUP BY t."publicationId", m.destination
      ), totals AS (
        SELECT g."publicationId" AS "publicationId",
               SUM(g.views)::bigint AS views, SUM(g.likes)::bigint AS likes,
               SUM(g.comments)::bigint AS comments, SUM(g.shares)::bigint AS shares,
               SUM(g.saves)::bigint AS saves,
               SUM(g.likes + g.comments + g.shares + g.saves)::bigint AS engagements
        FROM gains g
        GROUP BY g."publicationId"
      )
      SELECT x."publicationId"::text AS "publicationId", x.views, x.likes, x.comments, x.shares, x.saves,
             (SELECT g.destination::text FROM gains g
               WHERE g."publicationId" = x."publicationId" AND g.views > 0
               ORDER BY g.views DESC, g.destination ASC LIMIT 1) AS "bestDestination"
      FROM totals x
      ORDER BY ${order} DESC, x.views DESC, x."publicationId" DESC
      LIMIT ${limit}::int`;
    if (rows.length === 0) return { period, items: [] };

    const ids = rows.map((row) => row.publicationId);
    const [publications, deliveries] = await Promise.all([
      this.prisma.publication.findMany({
        where: { id: { in: ids }, workspaceId: scope.workspaceId },
        select: {
          id: true,
          baseText: true,
          firstPublishedAt: true,
          mediaAsset: { select: { id: true, thumbnailKey: true, updatedAt: true, durationMs: true } },
        },
      }),
      // Em quantos perfis o vídeo foi publicado, dentro dos filtros (não depende do período).
      this.prisma.publicationTarget.groupBy({
        by: ['publicationId'],
        where: {
          workspaceId: scope.workspaceId,
          publicationId: { in: ids },
          status: 'PUBLISHED',
          ...(scope.destination ? { destination: scope.destination } : {}),
          ...(scope.profileId ? { profileId: scope.profileId } : {}),
          ...(scope.blockId ? { profile: { workspaceId: scope.workspaceId, blockId: scope.blockId } } : {}),
        },
        _count: { _all: true },
      }),
    ]);
    const publicationOf = new Map(publications.map((publication) => [publication.id, publication]));
    const deliveriesOf = new Map(deliveries.map((group) => [group.publicationId, group._count._all]));

    return {
      period,
      items: rows.flatMap((row) => {
        const publication = publicationOf.get(row.publicationId);
        if (!publication) return [];
        return [
          {
            publicationId: publication.id,
            baseText: publication.baseText,
            mediaAssetId: publication.mediaAsset.id,
            thumbnailUrl: mediaThumbnailUrl(publication.mediaAsset),
            durationMs: publication.mediaAsset.durationMs,
            firstPublishedAt: publication.firstPublishedAt?.toISOString() ?? null,
            ...toCounts(row),
            deliveries: deliveriesOf.get(publication.id) ?? 0,
            bestDestination: row.bestDestination,
          },
        ];
      }),
    };
  }

  // ── Apoio ─────────────────────────────────────────────────────────────────
  private scopeOf(query: DashboardQuery, workspaceId: string): Scope {
    const period = resolvePeriod(query, appDay(new Date()));
    return {
      workspaceId,
      destination: query.destination,
      blockId: query.blockId,
      profileId: query.profileId,
      period,
      previous: previousPeriod(period),
    };
  }

  /**
   * Resposta guardada (se ainda serve ao schema do contrato) ou calculada agora e guardada. A versão do cache é
   * lida ANTES de consultar o banco: se a coleta derrubar o cache no meio, o que for guardado aqui não é lido
   * por ninguém.
   */
  private async cached<T>(
    scope: Scope,
    route: DashboardCacheRoute,
    extra: readonly (string | number)[],
    schema: z.ZodType<T>,
    load: () => Promise<T>,
  ): Promise<T> {
    const version = await dashboardCacheVersion(this.cache, scope.workspaceId);
    const key = dashboardCacheKey(scope.workspaceId, version, route, [
      scope.period.from,
      scope.period.to,
      scope.destination,
      scope.blockId,
      scope.profileId,
      ...extra,
    ]);
    const hit = schema.safeParse(await this.cache.getJson<unknown>(key));
    if (hit.success) return hit.data;
    const fresh = await load();
    await this.cache.setJson(key, fresh, DASHBOARD_CACHE_SECONDS);
    return fresh;
  }
}
