import { z } from 'zod';
import { destinationSchema, networkSchema } from '../enums.js';
import { dateOnlySchema, idSchema, isoDateTimeSchema } from '../fields.js';

/**
 * DASHBOARD — resultados das publicações feitas pelo Octopus (RF-01 a RF-06). Área de trabalho ativa.
 *
 *   GET /dashboard/summary      ALL → DashboardSummary      (RF-01, RF-03)
 *   GET /dashboard/timeseries   ALL → DashboardTimeseries   (RF-05: evolução diária)
 *   GET /dashboard/top-videos   ALL → DashboardTopVideos    (RF-06)
 *
 * FILTROS (os três endpoints; RF-02 e RF-04):
 *   from, to     dias no calendário de Brasília, inclusive. Padrão: o mês atual. Máximo de DASHBOARD_MAX_DAYS dias.
 *   destination  "rede" como aparece no produto: Instagram, TikTok, Facebook, YouTube ou YouTube Shorts.
 *   blockId      bloco de conexão.
 *   profileId    um perfil.
 *
 * O QUE OS NÚMEROS SIGNIFICAM
 *  - Visualizações, curtidas, comentários, compartilhamentos e salvamentos: o que as publicações do Octopus GANHARAM
 *    dentro do período (soma dos ganhos diários), não importa quando foram publicadas.
 *  - Engajamentos = curtidas + comentários + compartilhamentos + salvamentos (RF-03).
 *  - Seguidores ganhos: variação diária de seguidores dos perfis no período. É medida por perfil, não por vídeo;
 *    com filtro de destino, vale para os perfis daquela rede.
 *  - Nem toda rede fornece toda métrica. `unavailable` lista, por métrica, os destinos que NÃO a fornecem: a tela
 *    mostra "não disponível" para eles em vez de zero.
 *  - `previous` traz os mesmos totais do período imediatamente anterior, de mesmo tamanho, para a comparação.
 *
 * As respostas podem vir de cache por até DASHBOARD_CACHE_SECONDS; `updatedAt` é a hora da última coleta de
 * métricas considerada.
 */

export const DASHBOARD_MAX_DAYS = 366;
export const DASHBOARD_CACHE_SECONDS = 60;

export const dashboardQuerySchema = z
  .object({
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
    destination: destinationSchema.optional(),
    blockId: idSchema.optional(),
    profileId: idSchema.optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    error: 'O início do período deve ser anterior ao fim',
    path: ['to'],
  });
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export const periodSchema = z.object({ from: dateOnlySchema, to: dateOnlySchema });
export type Period = z.infer<typeof periodSchema>;

export const metricTotalsSchema = z.object({
  views: z.number().int(),
  likes: z.number().int(),
  comments: z.number().int(),
  shares: z.number().int(),
  saves: z.number().int(),
  /** likes + comments + shares + saves */
  engagements: z.number().int(),
  followersGained: z.number().int(),
  /** Entregas publicadas no período (um vídeo em 30 perfis conta 30). */
  deliveries: z.number().int(),
  /** Vídeos distintos publicados no período. */
  videos: z.number().int(),
});
export type MetricTotals = z.infer<typeof metricTotalsSchema>;

export const destinationBreakdownSchema = z.object({
  destination: destinationSchema,
  views: z.number().int(),
  likes: z.number().int(),
  comments: z.number().int(),
  shares: z.number().int(),
  saves: z.number().int(),
  engagements: z.number().int(),
  deliveries: z.number().int(),
  /** Perfis conectados que aceitam este destino (dentro dos filtros). */
  profiles: z.number().int(),
  /** Visualizações ganhas por dia, do mais antigo ao mais recente (até 14 pontos; para o micrográfico). */
  trend: z.array(z.number().int()),
});
export type DestinationBreakdown = z.infer<typeof destinationBreakdownSchema>;

export const dashboardSummarySchema = z.object({
  period: periodSchema,
  previousPeriod: periodSchema,
  totals: metricTotalsSchema,
  previous: metricTotalsSchema,
  /** Sempre os 5 destinos, na ordem do produto (zerados quando não há dados). Com filtro de destino, só ele. */
  byDestination: z.array(destinationBreakdownSchema),
  /** Entregas CRIADAS no período, por situação (taxa de sucesso das publicações). */
  deliveryStatus: z.object({
    total: z.number().int(),
    published: z.number().int(),
    failed: z.number().int(),
    queue: z.number().int(),
    other: z.number().int(),
  }),
  unavailable: z.object({
    views: z.array(destinationSchema),
    likes: z.array(destinationSchema),
    comments: z.array(destinationSchema),
    shares: z.array(destinationSchema),
    saves: z.array(destinationSchema),
    followers: z.array(networkSchema),
  }),
  /** Última coleta de métricas considerada (null = ainda não houve coleta). */
  updatedAt: isoDateTimeSchema.nullable(),
});
export type DashboardSummary = z.infer<typeof dashboardSummarySchema>;

export const timeseriesDaySchema = z.object({
  date: dateOnlySchema,
  views: z.number().int(),
  likes: z.number().int(),
  comments: z.number().int(),
  shares: z.number().int(),
  saves: z.number().int(),
  engagements: z.number().int(),
  followersGained: z.number().int(),
  /** Entregas publicadas neste dia. */
  deliveries: z.number().int(),
});
export type TimeseriesDay = z.infer<typeof timeseriesDaySchema>;

export const dashboardTimeseriesSchema = z.object({
  period: periodSchema,
  /** Um item por dia do período, sem buracos. */
  days: z.array(timeseriesDaySchema),
});
export type DashboardTimeseries = z.infer<typeof dashboardTimeseriesSchema>;

export const topVideosQuerySchema = dashboardQuerySchema.safeExtend({
  sort: z.enum(['views', 'engagements']).default('views'),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export type TopVideosQuery = z.infer<typeof topVideosQuerySchema>;

export const topVideoSchema = z.object({
  publicationId: idSchema,
  baseText: z.string(),
  mediaAssetId: idSchema,
  thumbnailUrl: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  firstPublishedAt: isoDateTimeSchema.nullable(),
  /** Ganhos no período, somando todos os perfis (dentro dos filtros). */
  views: z.number().int(),
  likes: z.number().int(),
  comments: z.number().int(),
  shares: z.number().int(),
  saves: z.number().int(),
  engagements: z.number().int(),
  /** Em quantos perfis foi publicado (dentro dos filtros). */
  deliveries: z.number().int(),
  /** Destino com mais visualizações no período (null se tudo zero). */
  bestDestination: destinationSchema.nullable(),
});
export type TopVideo = z.infer<typeof topVideoSchema>;

export const dashboardTopVideosSchema = z.object({
  period: periodSchema,
  items: z.array(topVideoSchema),
});
export type DashboardTopVideos = z.infer<typeof dashboardTopVideosSchema>;
