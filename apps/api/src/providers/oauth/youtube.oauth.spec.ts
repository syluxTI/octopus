import { describe, expect, it } from 'vitest';
import { YOUTUBE_NO_CHANNEL_MESSAGE } from '../errors/youtube.errors.js';
import { type FakeReplySource, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { YOUTUBE_OAUTH_SCOPES, YouTubeOAuthProvider } from './youtube.oauth.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'https://octopus.teste/api/v1/oauth/youtube/callback';
const CLIENT_SECRET = 'segredo-do-app-google';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE_TEXT = YOUTUBE_OAUTH_SCOPES.join(' ');

function setup(replies: FakeReplySource = []) {
  const { http, calls } = fakeFetch(replies);
  const provider = new YouTubeOAuthProvider({
    clientId: 'google-client-1',
    clientSecret: CLIENT_SECRET,
    http,
    now: () => NOW,
  });
  return { provider, calls };
}

const channel = {
  id: 'UC1234567890',
  snippet: {
    title: 'Estúdio Aurora',
    customUrl: '@estudioaurora',
    thumbnails: {
      default: { url: 'https://cdn.exemplo/88.jpg', width: 88, height: 88 },
      medium: { url: 'https://cdn.exemplo/240.jpg', width: 240, height: 240 },
      high: { url: 'https://cdn.exemplo/800.jpg', width: 800, height: 800 },
    },
  },
  statistics: {
    viewCount: '900100',
    subscriberCount: '12300',
    hiddenSubscriberCount: false,
    videoCount: '88',
  },
};

describe('YouTubeOAuthProvider', () => {
  it('monta a URL de autorização com acesso offline e consentimento forçado', () => {
    const { provider } = setup();
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, accountHint: 'UC-ignorado' }),
    );

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'google-client-1',
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope:
        'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly https://www.googleapis.com/auth/youtube.force-ssl',
      access_type: 'offline',
      prompt: 'consent',
      state: 'estado-1',
    });
    expect(provider.usesPkce).toBe(false);
    expect(provider.scopes).toEqual(YOUTUBE_OAUTH_SCOPES);
    // Onda 6: comentários.
    expect(provider.scopes).toContain('https://www.googleapis.com/auth/youtube.force-ssl');
  });

  it('troca o código por tokens', async () => {
    const { provider, calls } = setup([
      {
        json: {
          access_token: 'ya29.acesso-1',
          expires_in: 3920,
          refresh_token: '1//refresh-1',
          scope:
            'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
          token_type: 'Bearer',
        },
      },
    ]);
    const tokens = await provider.exchangeCode({ code: 'codigo-1', redirectUri: REDIRECT });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe(TOKEN_URL);
    expect(calls[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      code: 'codigo-1',
      client_id: 'google-client-1',
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT,
      grant_type: 'authorization_code',
    });
    expect(tokens).toEqual({
      accessToken: 'ya29.acesso-1',
      refreshToken: '1//refresh-1',
      accessTokenExpiresAt: new Date(NOW.getTime() + 3920 * 1000),
      refreshTokenExpiresAt: null,
      scopes: [
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly',
      ],
    });
  });

  it('recusa o login se o Google não mandar refresh token', async () => {
    const { provider } = setup([
      { json: { access_token: 'ya29.acesso-1', expires_in: 3600, scope: SCOPE_TEXT } },
    ]);
    const error = await providerRejection(provider.exchangeCode({ code: 'c', redirectUri: REDIRECT }));
    expect(error).toMatchObject({ kind: 'AUTH', code: 'missing_refresh_token' });
    expect(error.message).toContain('acesso permanente');
  });

  it('código recusado vira AUTH com orientação de reconectar, sem segredos', async () => {
    const { provider } = setup([
      { status: 400, json: { error: 'invalid_grant', error_description: 'Bad Request' } },
    ]);
    const error = await providerRejection(
      provider.exchangeCode({ code: 'codigo-usado', redirectUri: REDIRECT }),
    );
    expect(error).toMatchObject({ kind: 'AUTH', code: 'invalid_grant', httpStatus: 400 });
    expect(error.message).toBe(
      'O YouTube não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.',
    );
    expect(JSON.stringify([error.message, error.cause])).not.toMatch(/codigo-usado|segredo-do-app/);
  });

  it('refresh devolve o MESMO refresh token quando o Google não manda outro', async () => {
    const { provider, calls } = setup([
      { json: { access_token: 'ya29.acesso-2', expires_in: 3599, scope: SCOPE_TEXT, token_type: 'Bearer' } },
    ]);
    const tokens = await provider.refresh({ accessToken: 'ya29.acesso-1', refreshToken: '1//refresh-1' });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe(TOKEN_URL);
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: '1//refresh-1',
      client_id: 'google-client-1',
      client_secret: CLIENT_SECRET,
    });
    expect(tokens).toEqual({
      accessToken: 'ya29.acesso-2',
      refreshToken: '1//refresh-1',
      accessTokenExpiresAt: new Date(NOW.getTime() + 3599 * 1000),
      refreshTokenExpiresAt: null,
      scopes: [...YOUTUBE_OAUTH_SCOPES],
    });
  });

  it('refresh usa o refresh token novo se o Google mandar um', async () => {
    const { provider } = setup([
      { json: { access_token: 'a', expires_in: 10, refresh_token: '1//refresh-2' } },
    ]);
    expect((await provider.refresh({ accessToken: 'x', refreshToken: '1//refresh-1' })).refreshToken).toBe(
      '1//refresh-2',
    );
  });

  it('refresh revogado lança AUTH; sem refresh token também; 5xx continua TRANSIENT', async () => {
    const revoked = setup([
      {
        status: 400,
        json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
      },
    ]);
    expect(
      await providerRejection(revoked.provider.refresh({ accessToken: 'a', refreshToken: 'r' })),
    ).toMatchObject({
      kind: 'AUTH',
      code: 'invalid_grant',
      message: 'A conexão com o YouTube expirou ou foi revogada. Conecte a conta novamente.',
    });

    const missing = setup();
    expect(
      (await providerRejection(missing.provider.refresh({ accessToken: 'a', refreshToken: null }))).kind,
    ).toBe('AUTH');
    expect(missing.calls).toHaveLength(0);

    const unstable = setup([{ status: 503, text: 'Service Unavailable' }]);
    expect(
      (await providerRejection(unstable.provider.refresh({ accessToken: 'a', refreshToken: 'r' }))).kind,
    ).toBe('TRANSIENT');
  });

  it('fetchAccount lê o canal da conta com channels.list (mine=true)', async () => {
    const { provider, calls } = setup([{ json: { kind: 'youtube#channelListResponse', items: [channel] } }]);
    const account = await provider.fetchAccount('ya29.acesso-1');

    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(
      'https://www.googleapis.com/youtube/v3/channels',
    );
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      part: 'snippet,statistics',
      mine: 'true',
    });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer ya29.acesso-1');
    expect(account).toEqual({
      externalId: 'UC1234567890',
      displayName: 'Estúdio Aurora',
      username: 'estudioaurora',
      avatarUrl: 'https://cdn.exemplo/240.jpg',
      profiles: [
        {
          kind: 'YOUTUBE_CHANNEL',
          externalId: 'UC1234567890',
          name: 'Estúdio Aurora',
          username: 'estudioaurora',
          avatarUrl: 'https://cdn.exemplo/240.jpg',
          url: 'https://www.youtube.com/channel/UC1234567890',
          followerCount: 12_300,
        },
      ],
    });
  });

  it('inscritos ocultos viram null; canal sem identificador público fica sem username', async () => {
    const hidden = {
      id: 'UC2',
      snippet: { title: 'Canal Discreto', thumbnails: { default: { url: 'https://cdn.exemplo/88.jpg' } } },
      statistics: { subscriberCount: '0', hiddenSubscriberCount: true },
    };
    const { provider } = setup([{ json: { items: [hidden] } }]);
    const account = await provider.fetchAccount('t');
    expect(account.profiles[0]).toMatchObject({
      followerCount: null,
      username: null,
      avatarUrl: 'https://cdn.exemplo/88.jpg',
    });
  });

  it('conta Google sem canal: erro claro em pt-BR (lista vazia ou youtubeSignupRequired)', async () => {
    const empty = setup([{ json: { kind: 'youtube#channelListResponse', pageInfo: { totalResults: 0 } } }]);
    const fromEmptyList = await providerRejection(empty.provider.fetchAccount('t'));
    expect(fromEmptyList).toMatchObject({
      kind: 'PERMISSION',
      code: 'youtubeSignupRequired',
      message: YOUTUBE_NO_CHANNEL_MESSAGE,
    });

    const signup = setup([
      {
        status: 401,
        json: {
          error: { code: 401, message: 'Unauthorized', errors: [{ reason: 'youtubeSignupRequired' }] },
        },
      },
    ]);
    const fromError = await providerRejection(signup.provider.fetchAccount('t'));
    expect(fromError).toMatchObject({
      kind: 'PERMISSION',
      code: 'youtubeSignupRequired',
      message: YOUTUBE_NO_CHANNEL_MESSAGE,
    });
  });

  it('fetchAccount com token inválido lança AUTH', async () => {
    const { provider } = setup([
      {
        status: 401,
        json: { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } },
      },
    ]);
    expect((await providerRejection(provider.fetchAccount('t'))).kind).toBe('AUTH');
  });

  it('revoke manda o refresh token (ou o de acesso) no corpo, nunca na URL', async () => {
    const { provider, calls } = setup([{ text: '' }, { text: '' }]);
    await provider.revoke({ accessToken: 'ya29.acesso-1', refreshToken: '1//refresh-1' });
    await provider.revoke({ accessToken: 'ya29.acesso-1', refreshToken: null });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.toString()).toBe('https://oauth2.googleapis.com/revoke');
    expect(calls[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(calls[0]!.form)).toEqual({ token: '1//refresh-1' });
    expect(Object.fromEntries(calls[1]!.form)).toEqual({ token: 'ya29.acesso-1' });

    const failing = setup([{ status: 400, json: { error: 'invalid_token' } }]);
    expect(
      await providerRejection(failing.provider.revoke({ accessToken: 'a', refreshToken: null })),
    ).toMatchObject({
      kind: 'UNKNOWN',
      code: 'invalid_token',
    });
  });
});
