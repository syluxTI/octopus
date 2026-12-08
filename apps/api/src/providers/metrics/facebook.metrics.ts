import { ensureMetaOk, isMetaError } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, readNumber } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import type { MetricsAdapter, PostMetrics, ProfileCredentials } from '../provider.types.js';
import { classifyMetaPostError, readInsightValues } from './meta-metrics-common.js';
import { maskPostMetrics } from './metrics-catalog.js';
import { assertDestinationOf, MAX_COUNT, type PostMetricsInput, toCount } from './metrics-common.js';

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

export class FacebookMetricsAdapter implements MetricsAdapter {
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
    const { accessToken } = input.credentials;
    const response = await this.http.request({
      network: NETWORK,
      url: `${this.base}/${encodeURIComponent(input.externalId)}/video_insights`,
      query: { metric: FACEBOOK_POST_METRICS, access_token: accessToken },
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

    const values = readInsightValues(body);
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
