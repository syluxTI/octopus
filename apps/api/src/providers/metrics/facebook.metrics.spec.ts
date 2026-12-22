import { describe, expect, it } from 'vitest';
import type { ProfileCredentials } from '../provider.types.js';
import { type FakeReply, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { FACEBOOK_POST_METRICS, FACEBOOK_VIDEO_METRICS, FacebookMetricsAdapter } from './facebook.metrics.js';
import { isPostNotFound } from './metrics-common.js';

const PAGE_TOKEN = 'token-secreto-da-pagina-0123456789';
const PAGE_ID = '100200300';
const VIDEO_ID = '900800700';
const credentials: ProfileCredentials = {
  accessToken: PAGE_TOKEN,
  profileExternalId: PAGE_ID,
  accountExternalId: '555',
};

const insight = (name: string, value: unknown): Record<string, unknown> => ({
  name,
  period: 'lifetime',
  values: [{ value }],
});
const graphError = (code: number, subcode?: number): FakeReply => ({
  status: 400,
  json: {
    error: { message: `Recusado para ${PAGE_TOKEN}`, type: 'OAuthException', code, error_subcode: subcode },
  },
});

function setup(replies: Parameters<typeof fakeFetch>[0]) {
  const network = fakeFetch(replies);
  const adapter = new FacebookMetricsAdapter({ graphVersion: 'v27.0', http: network.http });
  const post = () =>
    adapter.fetchPostMetrics({ destination: 'FACEBOOK_REELS', credentials, externalId: VIDEO_ID });
  return { ...network, adapter, post };
}

describe('FacebookMetricsAdapter', () => {
  it('lê os números do Reel em video_insights; salvamentos não existem na rede', async () => {
    const { post, calls } = setup([
      {
        json: {
          data: [
            insight('fb_reels_total_plays', 900),
            insight('blue_reels_play_count', 700),
            insight('post_video_likes_by_reaction_type', { REACTION_LIKE: 40, REACTION_LOVE: 5 }),
            insight('post_video_social_actions', { COMMENT: 3, SHARE: 7 }),
          ],
        },
      },
    ]);

    await expect(post()).resolves.toEqual({ views: 900, likes: 45, comments: 3, shares: 7, saves: null });

    const [call] = calls;
    expect(call?.url.host).toBe('graph.facebook.com');
    expect(call?.url.pathname).toBe(`/v27.0/${VIDEO_ID}/video_insights`);
    expect(call?.url.searchParams.get('metric')).toBe(FACEBOOK_POST_METRICS);
    expect(call?.url.searchParams.get('access_token')).toBe(PAGE_TOKEN);
  });

  it('sem o total com repetições, usa as reproduções iniciais; curtidas como número também valem', async () => {
    const { post } = setup([
      {
        json: {
          data: [
            insight('blue_reels_play_count', '700'),
            insight('post_video_likes_by_reaction_type', 12),
            insight('post_video_social_actions', { COMMENT: 2 }),
          ],
        },
      },
    ]);

    await expect(post()).resolves.toEqual({ views: 700, likes: 12, comments: 2, shares: 0, saves: null });
  });

  it('o que a rede não mandou, ou mandou em formato que não dá para separar, vira null', async () => {
    const mixed = setup([{ json: { data: [insight('post_video_social_actions', 9)] } }]);
    await expect(mixed.post()).resolves.toEqual({
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });

    const empty = setup([{ json: { data: [] } }]);
    await expect(empty.post()).resolves.toEqual({
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });
  });

  it('token da Página recusado sai como AUTH, sem o token na mensagem', async () => {
    const { post, calls } = setup([graphError(190)]);

    const error = await providerRejection(post());

    expect(error.kind).toBe('AUTH');
    expect(error.message).not.toContain(PAGE_TOKEN);
    expect(calls).toHaveLength(1);
  });

  it('limite da rede sai como RATE_LIMIT', async () => {
    const error = await providerRejection(setup([graphError(80001)]).post());

    expect(error.kind).toBe('RATE_LIMIT');
  });

  it('falta de permissão sai como PERMISSION, sem sondar o post', async () => {
    const { post, calls } = setup([graphError(200)]);

    const error = await providerRejection(post());

    expect(error.kind).toBe('PERMISSION');
    expect(calls).toHaveLength(1);
  });

  it('Reel apagado: insights e leitura do vídeo recusados → POST_NOT_FOUND', async () => {
    const { post, calls } = setup([graphError(100, 33), graphError(100, 33)]);

    const error = await providerRejection(post());

    expect(isPostNotFound(error)).toBe(true);
    expect(calls[1]?.url.pathname).toBe(`/v27.0/${VIDEO_ID}`);
    expect(calls[1]?.url.searchParams.get('fields')).toBe('id');
  });

  it('insights recusados com o vídeo no ar: não é "post apagado"', async () => {
    const error = await providerRejection(setup([graphError(100), { json: { id: VIDEO_ID } }]).post());

    expect(error.kind).toBe('CONTENT');
    expect(isPostNotFound(error)).toBe(false);
  });

  it('seguidores da Página: `followers_count`, ou `fan_count` quando ele não vem', async () => {
    const page = setup([{ json: { followers_count: 5400, fan_count: 5000, id: PAGE_ID } }]);
    await expect(page.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 5400 });
    expect(page.calls[0]?.url.pathname).toBe(`/v27.0/${PAGE_ID}`);
    expect(page.calls[0]?.url.searchParams.get('fields')).toBe('followers_count,fan_count');
    expect(page.calls[0]?.url.searchParams.get('access_token')).toBe(PAGE_TOKEN);

    const classic = setup([{ json: { fan_count: 321, id: PAGE_ID } }]);
    await expect(classic.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 321 });

    const none = setup([{ json: { id: PAGE_ID } }]);
    await expect(none.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: null });
  });

  it('seguidores: token recusado sai como AUTH', async () => {
    const { adapter } = setup([graphError(190)]);

    const error = await providerRejection(adapter.fetchProfileMetrics({ credentials }));

    expect(error.kind).toBe('AUTH');
  });

  describe('vídeo comum da Página (decisão P8)', () => {
    const videoInsights: FakeReply = {
      json: {
        data: [
          insight('total_video_views', 1200),
          insight('total_video_reactions_by_type_total', { like: 30, love: 4, wow: 1 }),
          insight('total_video_stories_by_action_type', { like: 30, comment: 6, share: 2 }),
        ],
      },
    };

    it('com o formato informado, pede direto as métricas de vídeo comum', async () => {
      const { adapter, calls } = setup([videoInsights]);
      await expect(
        adapter.fetchPostMetrics({
          destination: 'FACEBOOK_REELS',
          credentials,
          externalId: VIDEO_ID,
          format: 'video',
        }),
      ).resolves.toEqual({ views: 1200, likes: 35, comments: 6, shares: 2, saves: null });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url.searchParams.get('metric')).toBe(FACEBOOK_VIDEO_METRICS);
    });

    it('com `reel` informado, não tenta as métricas de vídeo comum', async () => {
      const { adapter, calls } = setup([{ json: { data: [] } }]);
      await adapter.fetchPostMetrics({
        destination: 'FACEBOOK_REELS',
        credentials,
        externalId: VIDEO_ID,
        format: 'reel',
      });
      expect(calls).toHaveLength(1);
    });

    it('formato desconhecido e nenhuma reprodução de Reel: tenta as de vídeo comum', async () => {
      const { post, calls } = setup([{ json: { data: [] } }, videoInsights]);
      await expect(post()).resolves.toEqual({ views: 1200, likes: 35, comments: 6, shares: 2, saves: null });
      expect(calls.map((call) => call.url.searchParams.get('metric'))).toEqual([
        FACEBOOK_POST_METRICS,
        FACEBOOK_VIDEO_METRICS,
      ]);
    });
  });

  describe('link do post', () => {
    const link = (adapter: FacebookMetricsAdapter, format?: string) =>
      adapter.fetchPostPermalink({ destination: 'FACEBOOK_REELS', credentials, externalId: VIDEO_ID, format });

    it('devolve o `permalink_url` da rede, completando o caminho relativo', async () => {
      const { adapter, calls } = setup([{ json: { permalink_url: `/pagina/videos/${VIDEO_ID}/` } }]);
      await expect(link(adapter, 'video')).resolves.toBe(`https://www.facebook.com/pagina/videos/${VIDEO_ID}/`);
      expect(calls[0]?.url.pathname).toBe(`/v27.0/${VIDEO_ID}`);
      expect(calls[0]?.url.searchParams.get('fields')).toBe('permalink_url');
    });

    it('sem resposta útil, monta o endereço canônico de cada formato', async () => {
      const reel = setup([graphError(100)]);
      await expect(link(reel.adapter)).resolves.toBe(`https://www.facebook.com/reel/${VIDEO_ID}`);
      const video = setup([new Error('ECONNRESET')]);
      await expect(link(video.adapter, 'video')).resolves.toBe(
        `https://www.facebook.com/${PAGE_ID}/videos/${VIDEO_ID}/`,
      );
    });
  });
});
