import {
  addDays,
  daysBetween,
  DESTINATIONS,
  type DashboardSummary,
  type DashboardTimeseries,
  type DashboardTopVideos,
  type Destination,
  type DestinationBreakdown,
  type MetricTotals,
  type Period,
  type TimeseriesDay,
  type TopVideo,
} from '@octopus/shared';
import { countDays } from './filters';

/** Dados de exemplo dos testes do Dashboard, sempre no formato do contrato (contracts/dashboard.ts). */

export const DECEMBER: Period = { from: '2026-12-01', to: '2026-12-31' };
export const NOVEMBER: Period = { from: '2026-11-01', to: '2026-11-30' };

/** Período imediatamente anterior, de mesmo tamanho (como a API calcula `previousPeriod`). */
export function previousPeriodOf(period: Period): Period {
  const size = countDays(period.from, period.to);
  return { from: addDays(period.from, -size), to: addDays(period.from, -1) };
}

export function totalsFixture(overrides: Partial<MetricTotals> = {}): MetricTotals {
  return {
    views: 137036,
    likes: 6100,
    comments: 1200,
    shares: 1500,
    saves: 612,
    engagements: 9412,
    followersGained: 1286,
    deliveries: 46,
    videos: 12,
    ...overrides,
  };
}

/** Período anterior do cenário padrão: visualizações +12%, curtidas iguais, comentários −20%, sem base em compartilhamentos. */
export function previousTotalsFixture(overrides: Partial<MetricTotals> = {}): MetricTotals {
  return {
    views: 122354,
    likes: 6100,
    comments: 1500,
    shares: 0,
    saves: 600,
    engagements: 8200,
    followersGained: 1500,
    deliveries: 40,
    videos: 10,
    ...overrides,
  };
}

export const ZERO_TOTALS: MetricTotals = {
  views: 0,
  likes: 0,
  comments: 0,
  shares: 0,
  saves: 0,
  engagements: 0,
  followersGained: 0,
  deliveries: 0,
  videos: 0,
};

const BY_DESTINATION: Record<Destination, Omit<DestinationBreakdown, 'destination'>> = {
  INSTAGRAM_REELS: {
    views: 52340,
    likes: 2600,
    comments: 500,
    shares: 700,
    saves: 612,
    engagements: 4412,
    deliveries: 10,
    profiles: 5,
    trend: [2, 4, 3, 3, 9, 6, 7, 8, 6, 9, 12, 10, 11, 14],
  },
  TIKTOK_VIDEO: {
    views: 38120,
    likes: 1900,
    comments: 300,
    shares: 500,
    saves: 0,
    engagements: 2700,
    deliveries: 10,
    profiles: 5,
    trend: [4, 6, 5, 8, 7, 9, 3, 2],
  },
  FACEBOOK_REELS: {
    views: 21710,
    likes: 900,
    comments: 200,
    shares: 300,
    saves: 0,
    engagements: 1400,
    deliveries: 12,
    profiles: 31,
    trend: [3, 5, 4, 8, 5, 6, 9, 6, 7],
  },
  YOUTUBE_VIDEO: {
    views: 9760,
    likes: 300,
    comments: 100,
    shares: 0,
    saves: 0,
    engagements: 400,
    deliveries: 7,
    profiles: 5,
    trend: [0, 0, 0, 0, 0, 0, 0],
  },
  YOUTUBE_SHORTS: {
    views: 15106,
    likes: 400,
    comments: 100,
    shares: 0,
    saves: 0,
    engagements: 500,
    deliveries: 7,
    profiles: 1,
    trend: [2, 3, 6, 4, 5, 8, 7],
  },
};

export function breakdownFixture(
  destination: Destination,
  overrides: Partial<DestinationBreakdown> = {},
): DestinationBreakdown {
  return { destination, ...BY_DESTINATION[destination], ...overrides };
}

/** Nenhuma métrica indisponível. */
export const ALL_AVAILABLE: DashboardSummary['unavailable'] = {
  views: [],
  likes: [],
  comments: [],
  shares: [],
  saves: [],
  followers: [],
};

/**
 * Resumo padrão (dezembro de 2026): 137.036 visualizações, 9.412 engajamentos, 1.286 seguidores ganhos, 12
 * vídeos em 46 entregas. Indisponíveis (escolha do cenário de teste, não uma afirmação sobre as redes):
 * compartilhamentos nos dois destinos do YouTube; salvamentos fora do Instagram; seguidores no TikTok.
 */
export function summaryFixture(overrides: Partial<DashboardSummary> = {}): DashboardSummary {
  const period = overrides.period ?? DECEMBER;
  return {
    period,
    previousPeriod: previousPeriodOf(period),
    totals: totalsFixture(),
    previous: previousTotalsFixture(),
    byDestination: DESTINATIONS.map((destination) => breakdownFixture(destination)),
    deliveryStatus: { total: 48, published: 46, failed: 1, queue: 1, other: 0 },
    unavailable: {
      views: [],
      likes: [],
      comments: [],
      shares: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      saves: ['TIKTOK_VIDEO', 'FACEBOOK_REELS', 'YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      followers: ['TIKTOK'],
    },
    updatedAt: '2026-12-02T14:42:00.000Z',
    ...overrides,
  };
}

/** Resumo de uma área sem nada publicado nem coletado no período. */
export function emptySummaryFixture(overrides: Partial<DashboardSummary> = {}): DashboardSummary {
  return summaryFixture({
    totals: ZERO_TOTALS,
    previous: ZERO_TOTALS,
    byDestination: DESTINATIONS.map((destination) =>
      breakdownFixture(destination, {
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        saves: 0,
        engagements: 0,
        deliveries: 0,
        trend: [],
      }),
    ),
    deliveryStatus: { total: 0, published: 0, failed: 0, queue: 0, other: 0 },
    updatedAt: null,
    ...overrides,
  });
}

/** Um dia da série: o dia nº `index` (a partir de 0) tem (index + 1) mil visualizações. */
export function dayFixture(date: string, index: number, overrides: Partial<TimeseriesDay> = {}): TimeseriesDay {
  return {
    date,
    views: (index + 1) * 1000,
    likes: (index + 1) * 10,
    comments: index + 1,
    shares: 2,
    saves: 1,
    engagements: (index + 1) * 11 + 3,
    followersGained: index % 2 === 0 ? 10 + index : -3,
    deliveries: index === 0 ? 4 : 0,
    ...overrides,
  };
}

/** Série completa do período, um item por dia. */
export function timeseriesFixture(period: Period = DECEMBER): DashboardTimeseries {
  return { period, days: daysBetween(period.from, period.to).map((date, index) => dayFixture(date, index)) };
}

const video = (index: number): string => `d0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const media = (index: number): string => `e0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

export function topVideoFixture(overrides: Partial<TopVideo> = {}): TopVideo {
  return {
    publicationId: video(1),
    baseText: 'Três erros ao gravar na vertical',
    mediaAssetId: media(1),
    thumbnailUrl: null,
    durationMs: 32_000,
    firstPublishedAt: '2026-11-24T21:00:00.000Z',
    views: 41280,
    likes: 700,
    comments: 100,
    shares: 150,
    saves: 50,
    engagements: 1000,
    deliveries: 18,
    bestDestination: 'INSTAGRAM_REELS',
    ...overrides,
  };
}

/** Três vídeos: a ordem por visualizações (1, 2, 3) é diferente da ordem por engajamentos (2, 1, 3). */
export function topVideosFixture(): TopVideo[] {
  return [
    topVideoFixture(),
    topVideoFixture({
      publicationId: video(2),
      mediaAssetId: media(2),
      baseText: 'Bastidores do estúdio em 30 segundos',
      thumbnailUrl: '/api/v1/media/thumbs/bastidores.jpg',
      durationMs: 30_500,
      firstPublishedAt: '2026-12-01T15:30:00.000Z',
      views: 28740,
      engagements: 3912,
      deliveries: 1,
      bestDestination: 'TIKTOK_VIDEO',
    }),
    topVideoFixture({
      publicationId: video(3),
      mediaAssetId: media(3),
      baseText: '',
      durationMs: null,
      firstPublishedAt: null,
      views: 1,
      engagements: 1,
      deliveries: 2,
      bestDestination: null,
    }),
  ];
}

export function topVideosResponse(items: TopVideo[], period: Period = DECEMBER): DashboardTopVideos {
  return { period, items };
}
