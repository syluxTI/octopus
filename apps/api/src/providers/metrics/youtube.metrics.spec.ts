import { describe, expect, it } from 'vitest';
import type { ProfileCredentials } from '../provider.types.js';
import { type FakeReply, fakeFetch, providerRejection, type RecordedCall } from '../testing/fake-fetch.js';
import { isPostNotFound } from './metrics-common.js';
import { YOUTUBE_ANALYTICS_FIRST_DAY, YouTubeMetricsAdapter } from './youtube.metrics.js';

const TOKEN = 'ya29.token-secreto-do-youtube-0123456789';
const VIDEO_ID = 'dQw4w9WgXcQ';
const CHANNEL_ID = 'UC0000000000000000000001';
/** 02/12/2026 às 15h UTC = 02/12 às 7h no Pacífico. */
const NOW = new Date('2026-12-02T15:00:00.000Z');
const credentials: ProfileCredentials = {
  accessToken: TOKEN,
  profileExternalId: CHANNEL_ID,
  accountExternalId: CHANNEL_ID,
};

const apiError = (status: number, reason: string): FakeReply => ({
  status,
  json: {
    error: { code: status, message: `Recusado para ${TOKEN}`, errors: [{ reason, domain: 'youtube' }] },
  },
});
const video = (statistics: Record<string, unknown>): FakeReply => ({
  json: { kind: 'youtube#videoListResponse', items: [{ id: VIDEO_ID, statistics }] },
});
const shares = (value: unknown): FakeReply => ({
  json: {
    kind: 'youtubeAnalytics#resultTable',
    columnHeaders: [{ name: 'shares', columnType: 'METRIC', dataType: 'INTEGER' }],
    rows: [[value]],
  },
});

interface Script {
  videos?: FakeReply | Error;
  analytics?: FakeReply | Error;
  channels?: FakeReply | Error;
}

function setup(script: Script) {
  const route = (call: RecordedCall): FakeReply | Error => {
    const reply =
      call.url.host === 'youtubeanalytics.googleapis.com'
        ? script.analytics
        : call.url.pathname === '/youtube/v3/videos'
          ? script.videos
          : script.channels;
    return reply ?? new Error(`chamada inesperada: ${call.url.host}${call.url.pathname}`);
  };
  const network = fakeFetch(route);
  const adapter = new YouTubeMetricsAdapter({ http: network.http, now: () => NOW });
  return { ...network, adapter };
}

describe('YouTubeMetricsAdapter', () => {
  it.each(['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'] as const)(
    '%s: números em tempo real pela Data API e compartilhamentos pela Analytics',
    async (destination) => {
      const { adapter, calls } = setup({
        videos: video({ viewCount: '1000', likeCount: '50', commentCount: '4', favoriteCount: '0' }),
        analytics: shares(12),
      });

      await expect(
        adapter.fetchPostMetrics({
          destination,
          credentials,
          externalId: VIDEO_ID,
          publishedAt: new Date('2026-11-20T03:00:00.000Z'),
        }),
      ).resolves.toEqual({ views: 1000, likes: 50, comments: 4, shares: 12, saves: null });

      const [list, report] = calls;
      expect(list?.url.host).toBe('www.googleapis.com');
      expect(list?.url.pathname).toBe('/youtube/v3/videos');
      expect(Object.fromEntries(list?.url.searchParams ?? [])).toEqual({ part: 'statistics', id: VIDEO_ID });
      expect(list?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);

      expect(report?.url.pathname).toBe('/v2/reports');
      expect(Object.fromEntries(report?.url.searchParams ?? [])).toEqual({
        ids: 'channel==MINE',
        startDate: '2026-11-19',
        endDate: '2026-12-02',
        metrics: 'shares',
        filters: `video==${VIDEO_ID}`,
      });
      expect(report?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    },
  );

  it('sem a data da publicação, pede a Analytics desde o primeiro dia possível', async () => {
    const { adapter, calls } = setup({ videos: video({ viewCount: '1' }), analytics: shares(0) });

    await adapter.fetchPostMetrics({ destination: 'YOUTUBE_SHORTS', credentials, externalId: VIDEO_ID });

    expect(calls[1]?.url.searchParams.get('startDate')).toBe(YOUTUBE_ANALYTICS_FIRST_DAY);
  });

  it('contagem ausente (ex.: comentários desligados) vira null; Analytics sem linhas, compartilhamentos null', async () => {
    const { adapter } = setup({
      videos: video({ viewCount: '321' }),
      analytics: { json: { kind: 'youtubeAnalytics#resultTable', columnHeaders: [{ name: 'shares' }] } },
    });

    await expect(
      adapter.fetchPostMetrics({ destination: 'YOUTUBE_VIDEO', credentials, externalId: VIDEO_ID }),
    ).resolves.toEqual({ views: 321, likes: null, comments: null, shares: null, saves: null });
  });

  it('Analytics fora do ar, sem cota ou sem permissão: os outros números seguem, sem compartilhamentos', async () => {
    const statistics = video({ viewCount: '10', likeCount: '2', commentCount: '1' });
    const expected = { views: 10, likes: 2, comments: 1, shares: null, saves: null };
    const input = { destination: 'YOUTUBE_VIDEO', credentials, externalId: VIDEO_ID } as const;

    for (const analytics of [apiError(403, 'forbidden'), apiError(429, 'x'), new Error('ECONNRESET')]) {
      const { adapter } = setup({ videos: statistics, analytics });
      await expect(adapter.fetchPostMetrics(input)).resolves.toEqual(expected);
    }
  });

  it('token recusado pela Analytics sobe como AUTH', async () => {
    const { adapter } = setup({
      videos: video({ viewCount: '10' }),
      analytics: apiError(401, 'authorizationRequired'),
    });

    const error = await providerRejection(
      adapter.fetchPostMetrics({ destination: 'YOUTUBE_VIDEO', credentials, externalId: VIDEO_ID }),
    );

    expect(error.kind).toBe('AUTH');
  });

  it('vídeo que não existe mais: lista vazia ou `videoNotFound` → POST_NOT_FOUND, sem chamar a Analytics', async () => {
    const input = { destination: 'YOUTUBE_SHORTS', credentials, externalId: VIDEO_ID } as const;

    const empty = setup({ videos: { json: { kind: 'youtube#videoListResponse', items: [] } } });
    expect(isPostNotFound(await providerRejection(empty.adapter.fetchPostMetrics(input)))).toBe(true);
    expect(empty.calls).toHaveLength(1);

    const missing = setup({ videos: apiError(404, 'videoNotFound') });
    expect(isPostNotFound(await providerRejection(missing.adapter.fetchPostMetrics(input)))).toBe(true);
  });

  it('token recusado sai como AUTH, sem o token na mensagem', async () => {
    const { adapter } = setup({ videos: apiError(401, 'authorizationRequired') });

    const error = await providerRejection(
      adapter.fetchPostMetrics({ destination: 'YOUTUBE_VIDEO', credentials, externalId: VIDEO_ID }),
    );

    expect(error.kind).toBe('AUTH');
    expect(error.message).not.toContain(TOKEN);
    expect(isPostNotFound(error)).toBe(false);
  });

  it('cota do projeto esgotada sai como RATE_LIMIT, com a espera até a meia-noite do Pacífico', async () => {
    const { adapter } = setup({ videos: apiError(403, 'quotaExceeded') });

    const error = await providerRejection(
      adapter.fetchPostMetrics({ destination: 'YOUTUBE_VIDEO', credentials, externalId: VIDEO_ID }),
    );

    expect(error.kind).toBe('RATE_LIMIT');
    // 7h no Pacífico: faltam 17 horas para a cota zerar.
    expect(error.retryAfterSeconds).toBe(17 * 3600);
  });

  it('seguidores: `subscriberCount` do canal; contagem oculta vira null', async () => {
    const visible = setup({
      channels: { json: { items: [{ id: CHANNEL_ID, statistics: { subscriberCount: '12300' } }] } },
    });
    await expect(visible.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 12300 });
    expect(visible.calls[0]?.url.pathname).toBe('/youtube/v3/channels');
    expect(Object.fromEntries(visible.calls[0]?.url.searchParams ?? [])).toEqual({
      part: 'statistics',
      id: CHANNEL_ID,
    });

    const hidden = setup({
      channels: {
        json: { items: [{ statistics: { subscriberCount: '0', hiddenSubscriberCount: true } }] },
      },
    });
    await expect(hidden.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: null });

    const none = setup({ channels: { json: { items: [] } } });
    await expect(none.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: null });
  });

  it('seguidores: token recusado sai como AUTH', async () => {
    const { adapter } = setup({ channels: apiError(401, 'authorizationRequired') });

    const error = await providerRejection(adapter.fetchProfileMetrics({ credentials }));

    expect(error.kind).toBe('AUTH');
  });
});
