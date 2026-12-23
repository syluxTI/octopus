import { ensureMetaOk, isMetaError } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, readArray, readNumber } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import type { MetricsAdapter, PostMetrics, ProfileCredentials } from '../provider.types.js';
import { classifyMetaPostError, readInsightValues } from './meta-metrics-common.js';
import { maskPostMetrics } from './metrics-catalog.js';
import { assertDestinationOf, type PostMetricsInput, toCount } from './metrics-common.js';

/**
 * MÉTRICAS DO INSTAGRAM (Instagram API com Instagram Login) — docs/integracoes.md §1.6 e §8.1.
 *
 * POST   GET https://graph.instagram.com/<versão>/<IG_MEDIA_ID>/insights?metric=views,likes,comments,shares,saved
 *        As cinco métricas valem para Reels; o período é sempre `lifetime` (acumulado). Permissões:
 *        `instagram_business_basic` e `instagram_business_manage_insights` (pedidas no login).
 *        A rede pode atrasar os dados em até 48 h; métrica ainda sem dado não vem na resposta e sai `null`.
 * PERFIL GET https://graph.instagram.com/<versão>/me?fields=user_id,followers_count → total de seguidores.
 *
 * O ganho de seguidores do dia é calculado pelo Octopus (diferença entre medições): `follows_and_unfollows` não
 * devolve dados para contas com menos de 100 seguidores.
 */
const NETWORK = 'INSTAGRAM' as const;
const DESTINATION = 'INSTAGRAM_REELS' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.instagram.com';
export const INSTAGRAM_POST_METRICS = 'views,likes,comments,shares,saved';

export interface InstagramMetricsOptions {
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  now?: Clock;
}

export class InstagramMetricsAdapter implements MetricsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;

  constructor(options: InstagramMetricsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.base = `${options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${options.graphVersion}`;
  }

  async fetchPostMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    assertDestinationOf(NETWORK, input.destination);
    const { accessToken } = input.credentials;
    const response = await this.http.request({
      network: NETWORK,
      url: `${this.base}/${encodeURIComponent(input.externalId)}/insights`,
      query: { metric: INSTAGRAM_POST_METRICS, access_token: accessToken },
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
    return maskPostMetrics(DESTINATION, {
      views: toCount(values.get('views')),
      likes: toCount(values.get('likes')),
      comments: toCount(values.get('comments')),
      shares: toCount(values.get('shares')),
      saves: toCount(values.get('saved')),
    });
  }

  async fetchProfileMetrics(input: {
    credentials: ProfileCredentials;
  }): Promise<{ followers: number | null }> {
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/me`,
        query: { fields: 'user_id,followers_count', access_token: input.credentials.accessToken },
      }),
      this.now(),
    );
    // O exemplo oficial devolve `data: [{...}]`; aceita também o objeto direto (como no login).
    const user = asRecord(readArray(body, 'data')[0]) ?? body;
    return { followers: toCount(readNumber(user, 'followers_count')) };
  }
}
