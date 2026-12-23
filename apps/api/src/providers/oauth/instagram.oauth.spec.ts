import { describe, expect, it } from 'vitest';
import { type FakeReplySource, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { INSTAGRAM_OAUTH_SCOPES, InstagramOAuthProvider } from './instagram.oauth.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'https://octopus.teste/api/v1/oauth/instagram/callback';
const APP_SECRET = 'segredo-do-app-instagram';

function setup(replies: FakeReplySource = []) {
  const { http, calls } = fakeFetch(replies);
  const provider = new InstagramOAuthProvider({
    appId: 'ig-app-1',
    appSecret: APP_SECRET,
    graphVersion: 'v27.0',
    http,
    now: () => NOW,
  });
  return { provider, calls };
}

describe('InstagramOAuthProvider', () => {
  it('monta a URL de autorização do Instagram Login, sem escopo de comentários', () => {
    const { provider } = setup();
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, accountHint: 'ignorado' }),
    );

    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'ig-app-1',
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope:
        'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights,instagram_business_manage_comments',
      state: 'estado-1',
    });
    expect(provider.usesPkce).toBe(false);
    expect(provider.scopes).toEqual(INSTAGRAM_OAUTH_SCOPES);
    // Onda 6: comentários.
    expect(provider.scopes).toContain('instagram_business_manage_comments');
  });

  it('troca o código pelo token curto e este pelo de longa duração', async () => {
    const { provider, calls } = setup([
      {
        json: {
          data: [
            {
              access_token: 'token-curto',
              user_id: '178414',
              permissions: 'instagram_business_basic,instagram_business_content_publish',
            },
          ],
        },
      },
      { json: { access_token: 'token-longo', token_type: 'bearer', expires_in: 5_183_944 } },
    ]);

    const tokens = await provider.exchangeCode({ code: 'codigo-1#_', redirectUri: REDIRECT });

    const [exchange, longLived] = calls;
    expect(exchange!.method).toBe('POST');
    expect(exchange!.url.toString()).toBe('https://api.instagram.com/oauth/access_token');
    expect(exchange!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(exchange!.form)).toEqual({
      client_id: 'ig-app-1',
      client_secret: APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT,
      code: 'codigo-1', // sem o "#_" do retorno
    });
    expect(longLived!.method).toBe('GET');
    expect(longLived!.url.origin + longLived!.url.pathname).toBe('https://graph.instagram.com/access_token');
    expect(Object.fromEntries(longLived!.url.searchParams)).toEqual({
      grant_type: 'ig_exchange_token',
      client_secret: APP_SECRET,
      access_token: 'token-curto',
    });
    expect(tokens).toEqual({
      accessToken: 'token-longo',
      refreshToken: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + 5_183_944_000),
      refreshTokenExpiresAt: null,
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
    });
  });

  it('aceita a resposta da troca sem o invólucro `data` e usa os escopos pedidos se a rede não informar', async () => {
    const { provider } = setup([
      { json: { access_token: 'token-curto', user_id: 178414 } },
      { json: { access_token: 'token-longo', expires_in: 60 } },
    ]);
    const tokens = await provider.exchangeCode({ code: 'c', redirectUri: REDIRECT });
    expect(tokens.accessToken).toBe('token-longo');
    expect(tokens.scopes).toEqual([...INSTAGRAM_OAUTH_SCOPES]);
  });

  it('código recusado vira AUTH com orientação de reconectar, sem segredos', async () => {
    const { provider } = setup([
      {
        status: 400,
        json: {
          error_type: 'OAuthException',
          code: 400,
          error_message: 'Matching code was not found or was already used',
        },
      },
    ]);
    const error = await providerRejection(
      provider.exchangeCode({ code: 'codigo-usado', redirectUri: REDIRECT }),
    );

    expect(error.kind).toBe('AUTH');
    expect(error.code).toBe('OAuthException');
    expect(error.message).toBe(
      'O Instagram não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.',
    );
    expect(JSON.stringify([error.message, error.cause])).not.toMatch(/codigo-usado|segredo-do-app/);
  });

  it('falha passageira na troca continua TRANSIENT', async () => {
    const { provider } = setup([{ status: 503, text: 'indisponível' }]);
    expect((await providerRejection(provider.exchangeCode({ code: 'c', redirectUri: REDIRECT }))).kind).toBe(
      'TRANSIENT',
    );
  });

  it('refresh renova o próprio token de longa duração', async () => {
    const { provider, calls } = setup([
      { json: { access_token: 'token-novo', token_type: 'bearer', expires_in: 5_184_000 } },
    ]);
    const tokens = await provider.refresh({ accessToken: 'token-longo', refreshToken: null });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(
      'https://graph.instagram.com/refresh_access_token',
    );
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      grant_type: 'ig_refresh_token',
      access_token: 'token-longo',
    });
    expect(tokens).toEqual({
      accessToken: 'token-novo',
      refreshToken: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + 5_184_000_000),
      refreshTokenExpiresAt: null,
      // A renovação não informa permissões: lista vazia = quem grava mantém as guardadas.
      scopes: [],
    });
  });

  it('token com menos de 24 h (validade informada) volta como está, sem chamar a rede', async () => {
    const { provider, calls } = setup();
    const expiresIn60DaysMinus2Hours = new Date(NOW.getTime() + (60 * 24 - 2) * 3_600_000);
    const tokens = await provider.refresh({
      accessToken: 'token-recente',
      refreshToken: null,
      accessTokenExpiresAt: expiresIn60DaysMinus2Hours,
    });
    expect(calls).toHaveLength(0);
    expect(tokens).toMatchObject({
      accessToken: 'token-recente',
      accessTokenExpiresAt: expiresIn60DaysMinus2Hours,
      refreshToken: null,
      scopes: [],
    });
  });

  it('token antigo o bastante é renovado mesmo com a validade informada', async () => {
    const { provider, calls } = setup([{ json: { access_token: 'token-novo', expires_in: 100 } }]);
    const tokens = await provider.refresh({
      accessToken: 'token-antigo',
      refreshToken: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + 20 * 24 * 3_600_000),
    });
    expect(calls).toHaveLength(1);
    expect(tokens.accessToken).toBe('token-novo');
  });

  it('refresh de token vencido ou revogado lança AUTH', async () => {
    const { provider } = setup([
      {
        status: 400,
        json: {
          error: { message: 'Session has expired', type: 'OAuthException', code: 190, error_subcode: 463 },
        },
      },
    ]);
    const error = await providerRejection(
      provider.refresh({ accessToken: 'token-vencido', refreshToken: null }),
    );
    expect(error).toMatchObject({ kind: 'AUTH', code: '190/463' });
  });

  it('fetchAccount lê o perfil profissional em /me e usa user_id como identificador', async () => {
    const { provider, calls } = setup([
      {
        json: {
          data: [
            {
              user_id: '17841400000000001',
              id: '9900',
              username: 'padaria.paoquente',
              name: 'Padaria Pão Quente',
              account_type: 'Business',
              profile_picture_url: 'https://cdn.exemplo/foto.jpg',
              followers_count: 1234,
            },
          ],
        },
      },
    ]);
    const account = await provider.fetchAccount('token-longo');

    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe('https://graph.instagram.com/v27.0/me');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      fields: 'user_id,username,name,account_type,profile_picture_url,followers_count',
      access_token: 'token-longo',
    });
    expect(account).toEqual({
      externalId: '17841400000000001',
      displayName: 'Padaria Pão Quente',
      username: 'padaria.paoquente',
      avatarUrl: 'https://cdn.exemplo/foto.jpg',
      profiles: [
        {
          kind: 'INSTAGRAM_ACCOUNT',
          externalId: '17841400000000001',
          name: 'Padaria Pão Quente',
          username: 'padaria.paoquente',
          avatarUrl: 'https://cdn.exemplo/foto.jpg',
          url: null,
          followerCount: 1234,
        },
      ],
      meta: { accountType: 'Business' },
    });
  });

  it('fetchAccount aceita o objeto direto e campos ausentes', async () => {
    const { provider } = setup([{ json: { user_id: '17', username: 'conta' } }]);
    const account = await provider.fetchAccount('t');
    expect(account).toMatchObject({ externalId: '17', displayName: 'conta', avatarUrl: null });
    expect(account.profiles[0]).toMatchObject({ name: 'conta', followerCount: null, avatarUrl: null });
  });

  it('fetchAccount com token inválido lança AUTH e sem user_id lança UNKNOWN', async () => {
    const invalid = setup([
      { status: 400, json: { error: { code: 190, type: 'OAuthException', message: 'Invalid' } } },
    ]);
    expect((await providerRejection(invalid.provider.fetchAccount('t'))).kind).toBe('AUTH');

    const malformed = setup([{ json: { id: '9900' } }]);
    expect(await providerRejection(malformed.provider.fetchAccount('t'))).toMatchObject({
      kind: 'UNKNOWN',
      code: 'unexpected_response',
    });
  });
});
