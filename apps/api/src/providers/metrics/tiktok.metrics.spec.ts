import { describe, expect, it } from 'vitest';
import type { ProfileCredentials } from '../provider.types.js';
import { type FakeReply, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { isPostNotFound } from './metrics-common.js';
import { TikTokMetricsAdapter } from './tiktok.metrics.js';

const TOKEN = 'act.token-secreto-do-tiktok-0123456789';
const VIDEO_ID = '7300000000000000001';
const credentials: ProfileCredentials = {
  accessToken: TOKEN,
  profileExternalId: 'open-id-1',
  accountExternalId: 'open-id-1',
};
const OK = { code: 'ok', message: '', log_id: '20261202' };
const apiError = (status: number, code: string): FakeReply => ({
  status,
  json: { data: {}, error: { code, message: `Recusado para ${TOKEN}`, log_id: 'log-1' } },
});

function setup(replies: Parameters<typeof fakeFetch>[0]) {
  const network = fakeFetch(replies);
  const adapter = new TikTokMetricsAdapter({ http: network.http });
  const post = (externalId = VIDEO_ID) =>
    adapter.fetchPostMetrics({ destination: 'TIKTOK_VIDEO', credentials, externalId });
  return { ...network, adapter, post };
}

describe('TikTokMetricsAdapter', () => {
  it('consulta o vídeo pelo id em /v2/video/query/; salvamentos não existem na rede', async () => {
    const { post, calls } = setup([
      {
        json: {
          data: {
            videos: [{ id: VIDEO_ID, like_count: 10, comment_count: 2, share_count: 3, view_count: 400 }],
          },
          error: OK,
        },
      },
    ]);

    await expect(post()).resolves.toEqual({ views: 400, likes: 10, comments: 2, shares: 3, saves: null });

    const [call] = calls;
    expect(call?.method).toBe('POST');
    expect(call?.url.host).toBe('open.tiktokapis.com');
    expect(call?.url.pathname).toBe('/v2/video/query/');
    expect(call?.url.searchParams.get('fields')).toBe('id,like_count,comment_count,share_count,view_count');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(call?.body ?? '{}')).toEqual({ filters: { video_ids: [VIDEO_ID] } });
  });

  it('contagem que a rede não mandou vira null', async () => {
    const { post } = setup([{ json: { data: { videos: [{ id: VIDEO_ID, view_count: 7 }] }, error: OK } }]);

    await expect(post()).resolves.toEqual({
      views: 7,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });
  });

  it('`externalId` que é um publish_id ("v_..."): números null, sem chamar a rede e sem erro', async () => {
    const { post, calls } = setup([]);

    await expect(post('v_pub_file~v2-1.7300000000000000009')).resolves.toEqual({
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });
    expect(calls).toHaveLength(0);
  });

  it('vídeo que não volta na lista (apagado ou de outra conta) → POST_NOT_FOUND', async () => {
    const error = await providerRejection(setup([{ json: { data: { videos: [] }, error: OK } }]).post());

    expect(isPostNotFound(error)).toBe(true);
  });

  it('token recusado sai como AUTH, sem o token na mensagem', async () => {
    const error = await providerRejection(setup([apiError(401, 'access_token_invalid')]).post());

    expect(error.kind).toBe('AUTH');
    expect(error.code).toBe('access_token_invalid');
    expect(error.message).not.toContain(TOKEN);
    expect(isPostNotFound(error)).toBe(false);
  });

  it('limite da rede sai como RATE_LIMIT com a espera da janela de 1 minuto', async () => {
    const error = await providerRejection(setup([apiError(429, 'rate_limit_exceeded')]).post());

    expect(error.kind).toBe('RATE_LIMIT');
    expect(error.retryAfterSeconds).toBe(60);
  });

  it('escopo não autorizado sai como PERMISSION; erro interno, como TRANSIENT', async () => {
    const scope = await providerRejection(setup([apiError(403, 'scope_not_authorized')]).post());
    expect(scope.kind).toBe('PERMISSION');

    const internal = await providerRejection(setup([apiError(500, 'internal_error')]).post());
    expect(internal.kind).toBe('TRANSIENT');
  });

  it('seguidores: `follower_count` de /v2/user/info/', async () => {
    const { adapter, calls } = setup([
      { json: { data: { user: { open_id: 'open-id-1', follower_count: 5512 } }, error: OK } },
    ]);

    await expect(adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 5512 });
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url.pathname).toBe('/v2/user/info/');
    expect(calls[0]?.url.searchParams.get('fields')).toBe('open_id,follower_count');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('seguidores: sem o campo, null; token recusado, AUTH', async () => {
    const missing = setup([{ json: { data: { user: { open_id: 'open-id-1' } }, error: OK } }]);
    await expect(missing.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: null });

    const refused = setup([apiError(401, 'access_token_invalid')]);
    const error = await providerRejection(refused.adapter.fetchProfileMetrics({ credentials }));
    expect(error.kind).toBe('AUTH');
  });
});
