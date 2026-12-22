import { ensureMetaOk, isMetaError } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, readNumber } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import type { MetricsAdapter, PostMetrics, ProfileCredentials } from '../provider.types.js';
import { fetchFacebookPermalink } from '../publish/facebook-permalink.js';
import { classifyMetaPostError, readInsightValues } from './meta-metrics-common.js';
import { maskPostMetrics } from './metrics-catalog.js';
import {
  assertDestinationOf,
  MAX_COUNT,
  type PostMetricsInput,
  type PostPermalinkResolver,
  toCount,
} from './metrics-common.js';

/**
 * MÉTRICAS DO FACEBOOK (Reels de Página) — docs/integracoes.md §2.6 e §8.2. Token: o da Página.
 *
 * POST   GET https://graph.facebook.com/<versão>/<VIDEO_ID>/video_insights
 *            ?metric=fb_reels_total_plays,blue_reels_play_count,post_video_likes_by_reaction_type,post_video_social_actions
 *        Período `lifetime` (acumulado).
 *          visualizações     `fb_reels_total_plays` (com repetições, como o `views` do Instagram); se a rede não
 *                            mandar, `blue_reels_play_count` (sem repetições)
 *          curtidas          `post_video_likes_by_reaction_type`
 *          comentários       `post_video_social_actions`
 *          compartilhamentos `post_video_social_actions`
 *          salvamentos       a rede não fornece (sempre null — ver metrics-catalog.ts)
 * VÍDEO COMUM DA PÁGINA (decisão P8: vídeo acima de 90 s; docs/integracoes.md §8.10) — a mesma rota, com as
 *        métricas da seção de vídeos da referência (as de Reels não valem para ele):
 *            ?metric=total_video_views,total_video_reactions_by_type_total,total_video_stories_by_action_type
 *          visualizações     `total_video_views` (3 s ou mais, sem repetições)
 *          curtidas          `total_video_reactions_by_type_total` (soma das reações por tipo)
 *          comentários e compartilhamentos    `total_video_stories_by_action_type` (chaves "comment" e "share")
 *        QUAL CONJUNTO PEDIR: o `format` informado pela coleta (`platformState.format`). Sem ele, pede o de Reels
 *        e, se a rede não devolver nenhuma reprodução, tenta o de vídeo comum.
 * LINK   `fetchPostPermalink`: `GET /<VIDEO_ID>?fields=permalink_url`, com o endereço canônico de reserva
 *        (../publish/facebook-permalink.ts). A coleta usa para preencher entregas publicadas sem link.
 * PERFIL GET https://graph.facebook.com/<versão>/<PAGE_ID>?fields=followers_count,fan_count → seguidores da
 *        Página (nas Páginas da nova experiência `fan_count` devolve o mesmo que `followers_count`).
 *
 * FORMATO DOS VALORES — NÃO VERIFICADO na documentação oficial: a referência descreve as métricas ("número de
 * curtidas", "número de comentários e de compartilhamentos") mas não mostra o valor de
 * `post_video_likes_by_reaction_type` nem de `post_video_social_actions`. A leitura é defensiva:
 *   curtidas    número → ele mesmo; objeto (uma contagem por tipo de reação) → a soma das contagens;
 *   comentários e compartilhamentos    objeto → as chaves cujo nome contém "comment" e "share" (sem a chave, 0);
 *               qualquer outro formato → null (um número só não permite separar os dois).
 * A conferir com uma Página real na homologação.
 */
const NETWORK = 'FACEBOOK' as const;
const DESTINATION = 'FACEBOOK_REELS' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.facebook.com';
export const FACEBOOK_POST_METRICS =
  'fb_reels_total_plays,blue_reels_play_count,post_video_likes_by_reaction_type,post_video_social_actions';
/** Vídeo comum de Página (não Reel). */
export const FACEBOOK_VIDEO_METRICS =
  'total_video_views,total_video_reactions_by_type_total,total_video_stories_by_action_type';

export interface FacebookMetricsOptions {
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  now?: Clock;
}

/** Soma das contagens de um objeto `{ tipo: quantidade }`; um número vale por ele mesmo. */
function sumCounts(value: unknown): number | null {
  const record = asRecord(value);
  if (!record) return toCount(value);
  let total = 0;
  for (const item of Object.values(record)) total += toCount(item) ?? 0;
  return Math.min(total, MAX_COUNT);
}

/** Soma das chaves cujo nome casa com `pattern`; objeto sem a chave = 0; valor que não é objeto = null. */
function pickCount(value: unknown, pattern: RegExp): number | null {
  const record = asRecord(value);
  if (!record) return null;
  let total = 0;
  for (const [key, item] of Object.entries(record)) {
    if (pattern.test(key)) total += toCount(item) ?? 0;
  }
  return Math.min(total, MAX_COUNT);
}

export class FacebookMetricsAdapter implements MetricsAdapter, PostPermalinkResolver {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;

  constructor(options: FacebookMetricsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.base = `${options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${options.graphVersion}`;
  }

  async fetchPostMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    assertDestinationOf(NETWORK, input.destination);
    if (input.format === 'video') return this.videoMetrics(input);
    const reel = await this.reelMetrics(input);
    // Formato desconhecido e nenhuma reprodução de Reel: pode ser um vídeo comum (melhor esforço).
    if (input.format == null && reel.views === null) {
      try {
        const video = await this.videoMetrics(input);
        if (video.views !== null) return video;
      } catch {
        // Vale a leitura de Reel.
      }
    }
    return reel;
  }

  /** Link público do post; nunca vazio (endereço canônico quando a rede não devolve). */
  fetchPostPermalink(input: PostMetricsInput): Promise<string | null> {
    assertDestinationOf(NETWORK, input.destination);
    return fetchFacebookPermalink({
      http: this.http,
      base: this.base,
      accessToken: input.credentials.accessToken,
      pageId: input.credentials.profileExternalId,
      videoId: input.externalId,
      format: input.format === 'video' ? 'video' : 'reel',
    });
  }

  private async insights(input: PostMetricsInput, metric: string): Promise<Map<string, unknown>> {
    const { accessToken } = input.credentials;
    const response = await this.http.request({
      network: NETWORK,
      url: `${this.base}/${encodeURIComponent(input.externalId)}/video_insights`,
      query: { metric, access_token: accessToken },
    });
    if (isMetaError(response)) {
      throw await classifyMetaPostError(
        {
          http: this.http,
          network: NETWORK,
          base: this.base,
          accessToken,
          externalId: input.externalId,
          now: this.now(),
        },
        response,
      );
    }
    const body = asRecord(response.body);
    if (!body) throw unexpectedResponseError(NETWORK, response.status);
    return readInsightValues(body);
  }

  private async reelMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    const values = await this.insights(input, FACEBOOK_POST_METRICS);
    const actions = values.get('post_video_social_actions');
    return maskPostMetrics(DESTINATION, {
      views: toCount(values.get('fb_reels_total_plays')) ?? toCount(values.get('blue_reels_play_count')),
      likes: values.has('post_video_likes_by_reaction_type')
        ? sumCounts(values.get('post_video_likes_by_reaction_type'))
        : null,
      comments: pickCount(actions, /comment/i),
      shares: pickCount(actions, /share/i),
      saves: null,
    });
  }

  private async videoMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    const values = await this.insights(input, FACEBOOK_VIDEO_METRICS);
    const stories = values.get('total_video_stories_by_action_type');
    return maskPostMetrics(DESTINATION, {
      views: toCount(values.get('total_video_views')),
      likes: values.has('total_video_reactions_by_type_total')
        ? sumCounts(values.get('total_video_reactions_by_type_total'))
        : null,
      comments: pickCount(stories, /comment/i),
      shares: pickCount(stories, /share/i),
      saves: null,
    });
  }

  async fetchProfileMetrics(input: {
    credentials: ProfileCredentials;
  }): Promise<{ followers: number | null }> {
    const { accessToken, profileExternalId } = input.credentials;
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/${encodeURIComponent(profileExternalId)}`,
        query: { fields: 'followers_count,fan_count', access_token: accessToken },
      }),
      this.now(),
    );
    return { followers: toCount(readNumber(body, 'followers_count') ?? readNumber(body, 'fan_count')) };
  }
}
