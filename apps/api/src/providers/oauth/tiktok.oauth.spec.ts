import { describe, expect, it } from 'vitest';
import { type FakeReplySource, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { TIKTOK_OAUTH_SCOPES, TikTokOAuthProvider } from './tiktok.oauth.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'https://octopus.teste/api/v1/oauth/tiktok/callback';
const CLIENT_SECRET = 'segredo-do-app-tiktok';
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';

function setup(replies: FakeReplySource = []) {
  const { http, calls } = fakeFetch(replies);
  const provider = new TikTokOAuthProvider({
    clientKey: 'tt-key-1',
    clientSecret: CLIENT_SECRET,
    http,
    now: () => NOW,
  });
  return { provider, calls };
}

const ok = { code: 'ok', message: '', log_id: 'log-1' };
const tokenReply = (overrides: Record<string, unknown> = {}) => ({
  json: {
    access_token: 'act.acesso-1',
    expires_in: 7200,
    open_id: 'open-1',
    refresh_expires_in: 15_552_000,
    refresh_token: 'rft.refresh-1',
    scope: 'user.info.basic,video.upload',
    token_type: 'Bearer',
    ...overrides,
  },
});

describe('TikTokOAuthProvider', () => {
  it('monta a URL de autorização do fluxo web, sem PKCE', () => {
    const { provider } = setup();
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, accountHint: 'ignorado' }),
    );

    expect(url.origin + url.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_key: 'tt-key-1',
      response_type: 'code',
      scope: 'user.info.basic,user.info.profile,user.info.stats,video.upload,video.list',
      redirect_uri: REDIRECT,
      state: 'estado-1',
    });
    expect(provider.usesPkce).toBe(false);
    expect(provider.scopes).toEqual(TIKTOK_OAUTH_SCOPES);
  });

  it('troca o código e usa os prazos devolvidos pela rede', async () => {
    const { provider, calls } = setup([tokenReply()]);
    const tokens = await provider.exchangeCode({ code: 'codigo-1', redirectUri: REDIRECT });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe(TOKEN_URL);
    expect(calls[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      client_key: 'tt-key-1',
      client_secret: CLIENT_SECRET,
      code: 'codigo-1',
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT,
    });
    expect(tokens).toEqual({
      accessToken: 'act.acesso-1',
      refreshToken: 'rft.refresh-1',
      accessTokenExpiresAt: new Date(NOW.getTime() + 7200 * 1000),
      refreshTokenExpiresAt: new Date(NOW.getTime() + 15_552_000 * 1000),
      scopes: ['user.info.basic', 'video.upload'],
    });
  });

  it('não usa prazos fixos: vale o que a resposta trouxer', async () => {
    const { provider } = setup([
      tokenReply({ expires_in: 86_400, refresh_expires_in: 31_536_000, scope: undefined }),
    ]);
    const tokens = await provider.exchangeCode({ code: 'c', redirectUri: REDIRECT });
    expect(tokens.accessTokenExpiresAt).toEqual(new Date(NOW.getTime() + 86_400 * 1000));
    expect(tokens.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + 31_536_000 * 1000));
    expect(tokens.scopes).toEqual([...TIKTOK_OAUTH_SCOPES]);
  });

  it('código recusado vira AUTH; credencial do app recusada continua UNKNOWN', async () => {
    const refused = setup([
      {
        status: 400,
        json: { error: 'invalid_grant', error_description: 'Authorization code is expired.', log_id: 'l' },
      },
    ]);
    const error = await providerRejection(
      refused.provider.exchangeCode({ code: 'codigo-usado', redirectUri: REDIRECT }),
    );
    expect(error).toMatchObject({ kind: 'AUTH', code: 'invalid_grant' });
    expect(error.message).toBe(
      'O TikTok não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.',
    );
    expect(JSON.stringify([error.message, error.cause])).not.toMatch(/codigo-usado|segredo-do-app/);

    const misconfigured = setup([
      { status: 400, json: { error: 'invalid_client', error_description: 'x', log_id: 'l' } },
    ]);
    expect(
      await providerRejection(misconfigured.provider.exchangeCode({ code: 'c', redirectUri: REDIRECT })),
    ).toMatchObject({
      kind: 'UNKNOWN',
      code: 'invalid_client',
    });
  });

  it('refresh é ROTATIVO: devolve o refresh token novo e os prazos da resposta', async () => {
    const { provider, calls } = setup([
      tokenReply({
        access_token: 'act.acesso-2',
        refresh_token: 'rft.refresh-2',
        refresh_expires_in: 15_000_000,
      }),
    ]);
    const tokens = await provider.refresh({ accessToken: 'act.acesso-1', refreshToken: 'rft.refresh-1' });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe(TOKEN_URL);
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      client_key: 'tt-key-1',
      client_secret: CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: 'rft.refresh-1',
    });
    expect(tokens.accessToken).toBe('act.acesso-2');
    expect(tokens.refreshToken).toBe('rft.refresh-2');
    expect(tokens.refreshToken).not.toBe('rft.refresh-1');
    expect(tokens.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + 15_000_000 * 1000));
  });

  it('refresh recusado (refresh token substituído ou vencido) lança AUTH; sem refresh token também', async () => {
    const revoked = setup([
      {
        status: 400,
        json: { error: 'invalid_grant', error_description: 'Refresh token is invalid.', log_id: 'l' },
      },
    ]);
    expect(
      await providerRejection(revoked.provider.refresh({ accessToken: 'a', refreshToken: 'rft.velho' })),
    ).toMatchObject({
      kind: 'AUTH',
      code: 'invalid_grant',
      message: 'A conexão com o TikTok expirou ou foi revogada. Conecte a conta novamente.',
    });

    const missing = setup();
    expect(
      (await providerRejection(missing.provider.refresh({ accessToken: 'a', refreshToken: null }))).kind,
    ).toBe('AUTH');
    expect(missing.calls).toHaveLength(0);

    const unstable = setup([
      { status: 500, json: { error: { code: 'internal_error', message: '', log_id: 'l' } } },
    ]);
    expect(
      (await providerRejection(unstable.provider.refresh({ accessToken: 'a', refreshToken: 'r' }))).kind,
    ).toBe('TRANSIENT');
  });

  it('fetchAccount lê user/info e não consulta o criador (exigiria video.publish)', async () => {
    const { provider, calls } = setup([
      {
        json: {
          data: {
            user: {
              open_id: 'open-1',
              union_id: 'union-1',
              avatar_url: 'https://cdn.exemplo/avatar.jpg',
              display_name: 'Doceria Sabor de Minas',
              username: 'doceria.sabordeminas',
              profile_deep_link: 'https://vm.tiktok.com/exemplo/',
              follower_count: 15_300,
              likes_count: 90_000,
              video_count: 210,
            },
          },
          error: ok,
        },
      },
    ]);
    const account = await provider.fetchAccount('act.acesso-1');

    expect(calls).toHaveLength(1);
    const [info] = calls;
    expect(info!.method).toBe('GET');
    expect(info!.url.origin + info!.url.pathname).toBe('https://open.tiktokapis.com/v2/user/info/');
    expect(info!.url.searchParams.get('fields')).toBe(
      'open_id,union_id,avatar_url,display_name,username,profile_deep_link,follower_count,likes_count,video_count',
    );
    expect(info!.headers.get('authorization')).toBe('Bearer act.acesso-1');

    expect(account).toEqual({
      externalId: 'open-1',
      displayName: 'Doceria Sabor de Minas',
      username: 'doceria.sabordeminas',
      avatarUrl: 'https://cdn.exemplo/avatar.jpg',
      profiles: [
        {
          kind: 'TIKTOK_ACCOUNT',
          externalId: 'open-1',
          name: 'Doceria Sabor de Minas',
          username: 'doceria.sabordeminas',
          avatarUrl: 'https://cdn.exemplo/avatar.jpg',
          url: 'https://vm.tiktok.com/exemplo/',
          followerCount: 15_300,
          meta: { likesCount: 90_000, videoCount: 210 },
        },
      ],
      meta: { unionId: 'union-1' },
    });
  });

  it('fetchAccount sem nome usa o rótulo padrão', async () => {
    const { provider } = setup([{ json: { data: { user: { open_id: 'open-1' } }, error: ok } }]);
    expect((await provider.fetchAccount('t')).profiles[0]).toMatchObject({
      name: 'Conta do TikTok',
      username: null,
      url: null,
      followerCount: null,
    });
  });

  it('fetchAccount com token inválido lança AUTH já na primeira chamada', async () => {
    const { provider, calls } = setup([
      { status: 401, json: { data: {}, error: { code: 'access_token_invalid', message: 'x', log_id: 'l' } } },
    ]);
    expect(await providerRejection(provider.fetchAccount('t'))).toMatchObject({
      kind: 'AUTH',
      code: 'access_token_invalid',
    });
    expect(calls).toHaveLength(1);
  });

  it('revoke envia o token de acesso com as credenciais do aplicativo', async () => {
    const { provider, calls } = setup([{ json: {} }]);
    await expect(
      provider.revoke({ accessToken: 'act.acesso-1', refreshToken: 'rft.refresh-1' }),
    ).resolves.toBeUndefined();

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe('https://open.tiktokapis.com/v2/oauth/revoke/');
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      client_key: 'tt-key-1',
      client_secret: CLIENT_SECRET,
      token: 'act.acesso-1',
    });

    const failing = setup([
      { status: 400, json: { error: 'invalid_request', error_description: 'x', log_id: 'l' } },
    ]);
    expect(
      (await providerRejection(failing.provider.revoke({ accessToken: 'a', refreshToken: null }))).kind,
    ).toBe('UNKNOWN');
  });
});
