import { ensureTikTokOk } from '../errors/tiktok.errors.js';
import { readArray, readNumber, readRecord } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import type { MetricsAdapter, PostMetrics, ProfileCredentials } from '../provider.types.js';
import { maskPostMetrics } from './metrics-catalog.js';
import {
  assertDestinationOf,
  NO_POST_METRICS,
  type PostMetricsInput,
  postNotFoundError,
  toCount,
} from './metrics-common.js';

/**
 * MÉTRICAS DO TIKTOK (API v2) — docs/integracoes.md §3.6 e §8.3.
 *
 * POST   POST https://open.tiktokapis.com/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count
 *        corpo `{"filters":{"video_ids":["<VIDEO_ID>"]}}` (escopo `video.list`).
 *        A rede "confere se os vídeos pertencem ao usuário e devolve os detalhes": vídeo que não volta na lista
 *        não existe mais ou deixou de ser desta conta → post inexistente (a coleta para).
 *        Salvamentos: a rede não fornece (o objeto de vídeo não tem favoritos).
 * PERFIL GET https://open.tiktokapis.com/v2/user/info/?fields=open_id,follower_count (escopo `user.info.stats`).
 *
 * POST SEM ID PÚBLICO: quando o post é privado (único modo de aplicativo ainda não auditado) ou não passou pela
 * moderação, a publicação grava em `externalId` o `publish_id` (começa com "v_"), que NÃO é um id de vídeo. A
 * rede não oferece números para esse post: o adaptador devolve tudo `null`, sem chamar a rede e sem erro, e a
 * coleta segue na cadência normal. Não se tenta descobrir o id público.
 */
const NETWORK = 'TIKTOK' as const;
const DESTINATION = 'TIKTOK_VIDEO' as const;
const DEFAULT_API_BASE_URL = 'https://open.tiktokapis.com';
export const TIKTOK_VIDEO_FIELDS = 'id,like_count,comment_count,share_count,view_count';
export const TIKTOK_USER_FIELDS = 'open_id,follower_count';
/** Prefixo do `publish_id` (ver PublishOutcome em provider.types.ts). */
export const TIKTOK_PUBLISH_ID_PREFIX = 'v_';

export interface TikTokMetricsOptions {
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  apiBaseUrl?: string;
  now?: Clock;
}

export class TikTokMetricsAdapter implements MetricsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly api: string;

  constructor(options: TikTokMetricsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.api = `${options.apiBaseUrl ?? DEFAULT_API_BASE_URL}/v2`;
  }

  async fetchPostMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    assertDestinationOf(NETWORK, input.destination);
    if (input.externalId.startsWith(TIKTOK_PUBLISH_ID_PREFIX)) return { ...NO_POST_METRICS };

    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/video/query/`,
      query: { fields: TIKTOK_VIDEO_FIELDS },
      bearerToken: input.credentials.accessToken,
      json: { filters: { video_ids: [input.externalId] } },
    });
    const body = ensureTikTokOk(response, this.now());
    // Um único id pedido: o item devolvido é o vídeo (o `id` é um inteiro de 64 bits; não é comparado aqui).
    const video = readArray(readRecord(body, 'data'), 'videos')[0];
    if (video === undefined) throw postNotFoundError(NETWORK, response.status);

    return maskPostMetrics(DESTINATION, {
      views: toCount(readNumber(video, 'view_count')),
      likes: toCount(readNumber(video, 'like_count')),
      comments: toCount(readNumber(video, 'comment_count')),
      shares: toCount(readNumber(video, 'share_count')),
      saves: null,
    });
  }

  async fetchProfileMetrics(input: {
    credentials: ProfileCredentials;
  }): Promise<{ followers: number | null }> {
    const body = ensureTikTokOk(
      await this.http.request({
        network: NETWORK,
        url: `${this.api}/user/info/`,
        query: { fields: TIKTOK_USER_FIELDS },
        bearerToken: input.credentials.accessToken,
      }),
      this.now(),
    );
    const data = readRecord(body, 'data');
    const user = readRecord(data, 'user') ?? data;
    return { followers: toCount(readNumber(user, 'follower_count')) };
  }
}
