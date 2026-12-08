import { classifyYouTubeError, ensureYouTubeOk, isYouTubeError } from '../errors/youtube.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import {
  asArray,
  asRecord,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readString,
} from '../http/json.js';
import type { ProviderHttpClient, ProviderHttpResponse } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import { type MetricsAdapter, type PostMetrics, type ProfileCredentials } from '../provider.types.js';
import { maskPostMetrics } from './metrics-catalog.js';
import { assertDestinationOf, type PostMetricsInput, postNotFoundError, toCount } from './metrics-common.js';

/**
 * MÉTRICAS DO YOUTUBE (vídeo e Shorts usam o mesmo adaptador e o mesmo tipo de id) — docs/integracoes.md §4.6 e §8.4.
 *
 * POST, em tempo real (Data API, 1 unidade de cota por chamada):
 *        GET https://www.googleapis.com/youtube/v3/videos?part=statistics&id=<VIDEO_ID>
 *        `statistics.viewCount`, `likeCount`, `commentCount` (texto numérico). Campo ausente (ex.: comentários
 *        desligados) sai `null`. Erro `videoNotFound` ou lista `items` vazia → post inexistente (a coleta para).
 * COMPARTILHAMENTOS (Analytics API; a Data API não os fornece):
 *        GET https://youtubeanalytics.googleapis.com/v2/reports
 *            ?ids=channel==MINE&startDate=<dia>&endDate=<dia>&metrics=shares&filters=video==<VIDEO_ID>
 *        Relatório "Basic stats" (sem dimensões) com filtro de vídeo. Os dados chegam com 48 a 72 h de atraso:
 *        sem `rows` na resposta, o valor sai `null` (ainda sem dado), não zero.
 *        MELHOR ESFORÇO: se esta chamada falhar (cota, permissão `yt-analytics.readonly` não concedida, rede fora
 *        do ar), os compartilhamentos saem `null` e os outros números seguem. Só token recusado (AUTH) sobe.
 *        `startDate`: a véspera da publicação, quando a coleta informa `publishedAt`; sem ela, a data de
 *        `YOUTUBE_ANALYTICS_FIRST_DAY`. `endDate`: hoje no horário do Pacífico (o calendário da API).
 * SALVAMENTOS: a rede não fornece (`videosAddedToPlaylists` não é a mesma coisa).
 * PERFIL GET https://www.googleapis.com/youtube/v3/channels?part=statistics&id=<CHANNEL_ID>
 *        `statistics.subscriberCount` vem ARREDONDADO para 3 algarismos significativos (o ganho diário de canais
 *        grandes fica em degraus); com `hiddenSubscriberCount` o total sai `null`.
 */
const NETWORK = 'YOUTUBE' as const;
const DEFAULT_API_BASE_URL = 'https://www.googleapis.com';
const DEFAULT_ANALYTICS_BASE_URL = 'https://youtubeanalytics.googleapis.com';
const ANALYTICS_TIMEZONE = 'America/Los_Angeles';
/** Início do período pedido à Analytics quando a publicação não é informada (anterior a qualquer vídeo). */
export const YOUTUBE_ANALYTICS_FIRST_DAY = '2005-01-01';
export const YOUTUBE_VIDEO_NOT_FOUND = 'videoNotFound';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Ids de vídeo e de canal só têm estes caracteres; o valor entra no filtro da Analytics. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const pacificDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ANALYTICS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export interface YouTubeMetricsOptions {
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  apiBaseUrl?: string;
  analyticsBaseUrl?: string;
  now?: Clock;
}

export class YouTubeMetricsAdapter implements MetricsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly api: string;
  private readonly analytics: string;

  constructor(options: YouTubeMetricsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.api = `${options.apiBaseUrl ?? DEFAULT_API_BASE_URL}/youtube/v3`;
    this.analytics = `${options.analyticsBaseUrl ?? DEFAULT_ANALYTICS_BASE_URL}/v2`;
  }

  async fetchPostMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    assertDestinationOf(NETWORK, input.destination);
    const { accessToken } = input.credentials;
    const response = await this.http.request({
      network: NETWORK,
      url: `${this.api}/videos`,
      query: { part: 'statistics', id: input.externalId },
      bearerToken: accessToken,
    });
    if (isYouTubeError(response)) {
      const error = classifyYouTubeError(response, this.now());
      throw error.code === YOUTUBE_VIDEO_NOT_FOUND ? postNotFoundError(NETWORK, response.status) : error;
    }
    const body = asRecord(response.body);
    if (!body) throw unexpectedResponseError(NETWORK, response.status);
    const video = readArray(body, 'items')[0];
    if (video === undefined) throw postNotFoundError(NETWORK, response.status);

    const statistics = readRecord(video, 'statistics');
    return maskPostMetrics(input.destination, {
      views: toCount(readNumber(statistics, 'viewCount')),
      likes: toCount(readNumber(statistics, 'likeCount')),
      comments: toCount(readNumber(statistics, 'commentCount')),
      shares: await this.fetchShares(accessToken, input.externalId, input.publishedAt ?? null),
      saves: null,
    });
  }

  async fetchProfileMetrics(input: {
    credentials: ProfileCredentials;
  }): Promise<{ followers: number | null }> {
    const body = ensureYouTubeOk(
      await this.http.request({
        network: NETWORK,
        url: `${this.api}/channels`,
        query: { part: 'statistics', id: input.credentials.profileExternalId },
        bearerToken: input.credentials.accessToken,
      }),
      this.now(),
    );
    const statistics = readRecord(readArray(body, 'items')[0], 'statistics');
    if (readBoolean(statistics, 'hiddenSubscriberCount') === true) return { followers: null };
    return { followers: toCount(readNumber(statistics, 'subscriberCount')) };
  }

  /** Compartilhamentos acumulados do vídeo, pela Analytics API; null quando não há dado ou a chamada falha. */
  private async fetchShares(
    accessToken: string,
    videoId: string,
    publishedAt: Date | null,
  ): Promise<number | null> {
    if (!SAFE_ID.test(videoId)) return null;
    const now = this.now();
    let response: ProviderHttpResponse;
    try {
      response = await this.http.request({
        network: NETWORK,
        url: `${this.analytics}/reports`,
        query: {
          ids: 'channel==MINE',
          startDate: publishedAt
            ? new Date(publishedAt.getTime() - DAY_MS).toISOString().slice(0, 10)
            : YOUTUBE_ANALYTICS_FIRST_DAY,
          endDate: pacificDayFormatter.format(now),
          metrics: 'shares',
          filters: `video==${videoId}`,
        },
        bearerToken: accessToken,
      });
    } catch {
      return null;
    }
    if (isYouTubeError(response)) {
      const error = classifyYouTubeError(response, now);
      if (error.kind === 'AUTH') throw error;
      return null;
    }
    const body = asRecord(response.body);
    const row = asArray(readArray(body, 'rows')[0]);
    if (row.length === 0) return null;
    const headers = readArray(body, 'columnHeaders').map((header) => readString(header, 'name'));
    const index = headers.indexOf('shares');
    return toCount(row[index >= 0 ? index : 0]);
  }
}
