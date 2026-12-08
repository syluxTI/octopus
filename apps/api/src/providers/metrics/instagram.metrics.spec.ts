import { describe, expect, it } from 'vitest';
import type { ProfileCredentials } from '../provider.types.js';
import { type FakeReply, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { InstagramMetricsAdapter } from './instagram.metrics.js';
import { isPostNotFound, POST_NOT_FOUND_CODE } from './metrics-common.js';

const TOKEN = 'token-secreto-do-instagram-0123456789';
const MEDIA_ID = '17900000000000001';
const credentials: ProfileCredentials = {
  accessToken: TOKEN,
  profileExternalId: '17841400000000001',
  accountExternalId: '17841400000000001',
};

const insight = (name: string, value: unknown): Record<string, unknown> => ({
  name,
  period: 'lifetime',
  values: [{ value }],
  title: name,
  id: `${MEDIA_ID}/insights/${name}/lifetime`,
});
const graphError = (code: number, subcode?: number): FakeReply => ({
  status: 400,
  json: {
    error: { message: `Recusado para ${TOKEN}`, type: 'OAuthException', code, error_subcode: subcode },
  },
});

function setup(replies: Parameters<typeof fakeFetch>[0]) {
  const network = fakeFetch(replies);
  const adapter = new InstagramMetricsAdapter({ graphVersion: 'v27.0', http: network.http });
  const post = () =>
    adapter.fetchPostMetrics({ destination: 'INSTAGRAM_REELS', credentials, externalId: MEDIA_ID });
  return { ...network, adapter, post };
}

describe('InstagramMetricsAdapter', () => {
  it('lê os cinco números do Reel na consulta oficial de insights', async () => {
    const { post, calls } = setup([
      {
        json: {
          data: [
            insight('views', 1500),
            insight('likes', 120),
            insight('comments', 8),
            insight('shares', 15),
            insight('saved', 30),
          ],
        },
      },
    ]);

    await expect(post()).resolves.toEqual({ views: 1500, likes: 120, comments: 8, shares: 15, saves: 30 });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.method).toBe('GET');
    expect(call?.url.host).toBe('graph.instagram.com');
    expect(call?.url.pathname).toBe(`/v27.0/${MEDIA_ID}/insights`);
    expect(call?.url.searchParams.get('metric')).toBe('views,likes,comments,shares,saved');
    expect(call?.url.searchParams.get('access_token')).toBe(TOKEN);
  });

  it('métrica que a rede não mandou vira null; `total_value` também é aceito', async () => {
    const { post } = setup([
      {
        json: {
          data: [
            insight('views', '2000'),
            { name: 'likes', period: 'lifetime', total_value: { value: 77 } },
            insight('comments', -3),
          ],
        },
      },
    ]);

    await expect(post()).resolves.toEqual({
      views: 2000,
      likes: 77,
      comments: null,
      shares: null,
      saves: null,
    });
  });

  it('lista vazia (dados ainda não disponíveis) devolve tudo null, sem erro', async () => {
    const { post } = setup([{ json: { data: [] } }]);

    await expect(post()).resolves.toEqual({
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });
  });

  it('token recusado sai como AUTH, sem o token na mensagem e sem sondar o post', async () => {
    const { post, calls } = setup([graphError(190, 463)]);

    const error = await providerRejection(post());

    expect(error.kind).toBe('AUTH');
    expect(error.code).toBe('190/463');
    expect(error.message).not.toContain(TOKEN);
    expect(isPostNotFound(error)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('limite da rede sai como RATE_LIMIT com o prazo informado', async () => {
    const { post } = setup([
      {
        ...graphError(4),
        headers: {
          'x-business-use-case-usage': JSON.stringify({
            '1': [{ type: 'instagram', estimated_time_to_regain_access: 12 }],
          }),
        },
      },
    ]);

    const error = await providerRejection(post());

    expect(error.kind).toBe('RATE_LIMIT');
    expect(error.retryAfterSeconds).toBe(12 * 60);
  });

  it('post apagado: os insights e a leitura do próprio post são recusados → POST_NOT_FOUND', async () => {
    const { post, calls } = setup([graphError(100, 33), graphError(100, 33)]);

    const error = await providerRejection(post());

    expect(isPostNotFound(error)).toBe(true);
    expect(error.code).toBe(POST_NOT_FOUND_CODE);
    expect(error.message).not.toContain(TOKEN);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url.pathname).toBe(`/v27.0/${MEDIA_ID}`);
    expect(calls[1]?.url.searchParams.get('fields')).toBe('id');
  });

  it('insights recusados mas o post existe: segue o erro original, não é "post apagado"', async () => {
    const { post } = setup([graphError(100), { json: { id: MEDIA_ID } }]);

    const error = await providerRejection(post());

    expect(error.kind).toBe('CONTENT');
    expect(error.code).toBe('100');
    expect(isPostNotFound(error)).toBe(false);
  });

  it('a sonda do post que falha por token ou por rede não vira "post apagado"', async () => {
    const expired = await providerRejection(setup([graphError(100), graphError(190)]).post());
    expect(expired.kind).toBe('AUTH');

    const offline = await providerRejection(setup([graphError(100), new Error('rede fora do ar')]).post());
    expect(offline.kind).toBe('CONTENT');
    expect(isPostNotFound(offline)).toBe(false);
  });

  it('falha de transporte sai como TRANSIENT', async () => {
    const error = await providerRejection(setup([new Error('ECONNRESET')]).post());

    expect(error.kind).toBe('TRANSIENT');
  });

  it('recusa destino de outra rede (erro de programação)', async () => {
    const { adapter } = setup([]);

    await expect(
      adapter.fetchPostMetrics({ destination: 'TIKTOK_VIDEO', credentials, externalId: MEDIA_ID }),
    ).rejects.toThrow('não é da rede');
  });

  it('seguidores: lê `followers_count` do formato oficial (`data`) e do objeto direto', async () => {
    const listed = setup([{ json: { data: [{ user_id: '1', followers_count: 1234 }] } }]);
    await expect(listed.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 1234 });
    expect(listed.calls[0]?.url.pathname).toBe('/v27.0/me');
    expect(listed.calls[0]?.url.searchParams.get('fields')).toBe('user_id,followers_count');

    const direct = setup([{ json: { user_id: '1', followers_count: 99 } }]);
    await expect(direct.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: 99 });

    const missing = setup([{ json: { user_id: '1' } }]);
    await expect(missing.adapter.fetchProfileMetrics({ credentials })).resolves.toEqual({ followers: null });
  });

  it('seguidores: token recusado sai como AUTH', async () => {
    const { adapter } = setup([graphError(190)]);

    const error = await providerRejection(adapter.fetchProfileMetrics({ credentials }));

    expect(error.kind).toBe('AUTH');
  });
});
