import { type Destination, DESTINATION_NETWORK, DESTINATIONS, type Network, NETWORKS } from '@octopus/shared';
import type { PostMetrics } from '../provider.types.js';

/**
 * O QUE CADA DESTINO FORNECE — o ÚNICO lugar que diz quais métricas existem em cada rede (docs/integracoes.md
 * §1.6, §2.6, §3.6 e §4.6). Daqui saem:
 *   - o `unavailable` do Dashboard (a tela mostra "não disponível" em vez de zero);
 *   - a máscara aplicada por todos os adaptadores, inclusive a simulação (`maskPostMetrics`): métrica que o
 *     destino não fornece sai sempre `null`, nunca um número.
 *
 * Mudou o que uma rede entrega? Altere só esta tabela (e o adaptador da rede).
 *
 *   Instagram Reels   tudo (insights da mídia: views, likes, comments, shares, saved)
 *   Facebook Reels    sem salvamentos (não há métrica de salvamento na referência de video_insights)
 *   TikTok            sem salvamentos (o objeto de vídeo não tem favoritos; só a Research API tem)
 *   YouTube / Shorts  sem salvamentos; compartilhamentos vêm da Analytics API, com atraso de 48 a 72 h
 *   Seguidores        as quatro redes informam o total atual do perfil; o ganho do dia é calculado pelo Octopus
 */
export const POST_METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'saves'] as const;
export type PostMetricKey = (typeof POST_METRIC_KEYS)[number];

const EVERYTHING: Readonly<Record<PostMetricKey, boolean>> = {
  views: true,
  likes: true,
  comments: true,
  shares: true,
  saves: true,
};
const NO_SAVES: Readonly<Record<PostMetricKey, boolean>> = { ...EVERYTHING, saves: false };

export const DESTINATION_POST_METRICS: Readonly<
  Record<Destination, Readonly<Record<PostMetricKey, boolean>>>
> = {
  INSTAGRAM_REELS: EVERYTHING,
  TIKTOK_VIDEO: NO_SAVES,
  FACEBOOK_REELS: NO_SAVES,
  YOUTUBE_VIDEO: NO_SAVES,
  YOUTUBE_SHORTS: NO_SAVES,
};

/** Redes que informam o total de seguidores do perfil. */
export const NETWORK_PROVIDES_FOLLOWERS: Readonly<Record<Network, boolean>> = {
  FACEBOOK: true,
  INSTAGRAM: true,
  TIKTOK: true,
  YOUTUBE: true,
};

export function providesPostMetric(destination: Destination, metric: PostMetricKey): boolean {
  return DESTINATION_POST_METRICS[destination][metric];
}

/** Os números do post com `null` em tudo que o destino não fornece. */
export function maskPostMetrics(destination: Destination, metrics: PostMetrics): PostMetrics {
  const provided = DESTINATION_POST_METRICS[destination];
  return {
    views: provided.views ? metrics.views : null,
    likes: provided.likes ? metrics.likes : null,
    comments: provided.comments ? metrics.comments : null,
    shares: provided.shares ? metrics.shares : null,
    saves: provided.saves ? metrics.saves : null,
  };
}

export interface UnavailableMetrics {
  views: Destination[];
  likes: Destination[];
  comments: Destination[];
  shares: Destination[];
  saves: Destination[];
  followers: Network[];
}

/**
 * Por métrica, os destinos (e, para seguidores, as redes) que NÃO a fornecem, na ordem do produto.
 * Com `destination`, considera só ele e a rede dele.
 */
export function unavailableMetrics(destination?: Destination): UnavailableMetrics {
  const destinations = destination ? [destination] : [...DESTINATIONS];
  const networks = destination ? [DESTINATION_NETWORK[destination]] : [...NETWORKS];
  const missing = (metric: PostMetricKey): Destination[] =>
    destinations.filter((item) => !DESTINATION_POST_METRICS[item][metric]);
  return {
    views: missing('views'),
    likes: missing('likes'),
    comments: missing('comments'),
    shares: missing('shares'),
    saves: missing('saves'),
    followers: networks.filter((network) => !NETWORK_PROVIDES_FOLLOWERS[network]),
  };
}
