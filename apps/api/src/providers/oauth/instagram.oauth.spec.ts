import { describe, expect, it } from 'vitest';
import { type FakeReplySource, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { INSTAGRAM_OAUTH_SCOPES, InstagramOAuthProvider } from './instagram.oauth.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'https://octopus.teste/api/v1/oauth/instagram/callback';
const APP_SECRET = 'segredo-do-app-meta';
const GRAPH = 'https://graph.facebook.com/v27.0';

function setup(replies: FakeReplySource = []) {
  const { http, calls } = fakeFetch(replies);
  const provider = new InstagramOAuthProvider({
    appId: 'meta-app-1',
    appSecret: APP_SECRET,
    configId: 'config-1',
    graphVersion: 'v27.0',
    http,
    now: () => NOW,
  });
  return { provider, calls };
}

const accounts = (...ids: string[]) => ({
  json: { data: ids.map((id) => ({ id, username: `conta_${id}` })), paging: { cursors: { after: 'fim' } } },
});
const profile = (id: string) => ({ json: { id, username: `conta_${id}` } });
const invalidToken = {
  status: 400,
  json: { error: { code: 190, type: 'OAuthException', message: 'Invalid' } },
};

describe('InstagramOAuthProvider (Unified Login)', () => {
  it('monta a URL de autorização com a configuração de login, sem `scope`', () => {
    const { provider } = setup();
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, accountHint: 'ignorado' }),
    );

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'meta-app-1',
      config_id: 'config-1',
      redirect_uri: REDIRECT,
      response_type: 'code',
      prompt: 'login',
      state: 'estado-1',
    });
    expect(provider.usesPkce).toBe(false);
    expect(provider.scopes).toEqual(INSTAGRAM_OAUTH_SCOPES);
  });

  it('troca o código pelo token, sem validade, com as permissões de debug_token', async () => {
    const { provider, calls } = setup([
      { json: { access_token: 'token-1', token_type: 'bearer' } },
      { json: { data: { is_valid: true, scopes: ['instagram_basic', 'instagram_content_publish'] } } },
    ]);
    const tokens = await provider.exchangeCode({ code: 'codigo-1', redirectUri: REDIRECT });

    const [exchange, debug] = calls;
    expect(exchange!.method).toBe('GET');
    expect(exchange!.url.origin + exchange!.url.pathname).toBe(`${GRAPH}/oauth/access_token`);
    expect(Object.fromEntries(exchange!.url.searchParams)).toEqual({
      client_id: 'meta-app-1',
      client_secret: APP_SECRET,
      redirect_uri: REDIRECT,
      code: 'codigo-1',
    });
    expect(debug!.url.origin + debug!.url.pathname).toBe(`${GRAPH}/debug_token`);
    expect(debug!.url.searchParams.get('input_token')).toBe('token-1');
    expect(tokens).toEqual({
      accessToken: 'token-1',
      refreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      scopes: ['instagram_basic', 'instagram_content_publish'],
    });
  });

  it('guarda a validade quando a rede informa e segue sem a lista de permissões se debug_token falhar', async () => {
    const { provider } = setup([{ json: { access_token: 'token-1', expires_in: 60 } }, invalidToken]);
    const tokens = await provider.exchangeCode({ code: 'c', redirectUri: REDIRECT });
    expect(tokens.accessTokenExpiresAt).toEqual(new Date(NOW.getTime() + 60_000));
    expect(tokens.scopes).toEqual([...INSTAGRAM_OAUTH_SCOPES]);
  });

  it('código recusado vira AUTH com orientação de reconectar, sem segredos; falha passageira continua TRANSIENT', async () => {
    const refused = setup([
      { status: 400, json: { error: { code: 100, type: 'OAuthException', message: 'Code already used' } } },
    ]);
    const error = await providerRejection(
      refused.provider.exchangeCode({ code: 'codigo-usado', redirectUri: REDIRECT }),
    );
    expect(error.kind).toBe('AUTH');
    expect(error.message).toBe(
      'O Instagram não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.',
    );
    expect(JSON.stringify([error.message, error.cause])).not.toMatch(/codigo-usado|segredo-do-app/);

    const down = setup([{ status: 503, text: 'indisponível' }]);
    expect(
      (await providerRejection(down.provider.exchangeCode({ code: 'c', redirectUri: REDIRECT }))).kind,
    ).toBe('TRANSIENT');
  });

  it('refresh devolve o conjunto atual enquanto ele vale e lança AUTH depois, sem chamar a rede', async () => {
    const { provider, calls } = setup();
    const expiry = new Date(NOW.getTime() + 3_600_000);
    await expect(
      provider.refresh({ accessToken: 't', refreshToken: null, accessTokenExpiresAt: expiry }),
    ).resolves.toEqual({
      accessToken: 't',
      refreshToken: null,
      accessTokenExpiresAt: expiry,
      refreshTokenExpiresAt: null,
      scopes: [],
    });
    for (const accessTokenExpiresAt of [NOW, null]) {
      const error = await providerRejection(
        provider.refresh({ accessToken: 't', refreshToken: null, accessTokenExpiresAt }),
      );
      expect(error.kind).toBe('AUTH');
    }
    expect(calls).toHaveLength(0);
  });

  it('fetchAccount acha a conta liberada e lê o perfil pelo id dela', async () => {
    const { provider, calls } = setup([
      accounts('17841400000000001'),
      {
        json: {
          id: '17841400000000001',
          username: 'padaria.paoquente',
          name: 'Padaria Pão Quente',
          profile_picture_url: 'https://cdn.exemplo/foto.jpg',
          followers_count: 1234,
        },
      },
    ]);
    const account = await provider.fetchAccount('token-1');

    expect(calls.map((call) => call.url.origin + call.url.pathname)).toEqual([
      `${GRAPH}/me/assigned_instagram_accounts`,
      `${GRAPH}/17841400000000001`,
    ]);
    expect(calls[1]!.url.searchParams.get('fields')).toBe(
      'id,username,name,profile_picture_url,followers_count',
    );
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
    });
  });

  it('lê todas as páginas da lista de contas', async () => {
    const { provider, calls } = setup([
      { json: { data: [{ id: '1' }], paging: { cursors: { after: 'c1' }, next: 'https://proxima' } } },
      accounts('2'),
      profile('2'),
    ]);
    const account = await provider.fetchAccount('t', { expectedExternalId: '2' });
    expect(calls[1]!.url.searchParams.get('after')).toBe('c1');
    expect(account.externalId).toBe('2');
  });

  it('conexão nova com várias contas: ignora as já conectadas e, sobrando mais de uma, não escolhe', async () => {
    const one = setup([accounts('1', '2'), profile('2')]);
    expect((await one.provider.fetchAccount('t', { connectedExternalIds: ['1'] })).externalId).toBe('2');

    // Só contas já conectadas: devolve uma, e quem chama avisa que ela está em outro bloco.
    const taken = setup([accounts('1', '2'), profile('1')]);
    expect((await taken.provider.fetchAccount('t', { connectedExternalIds: ['1', '2'] })).externalId).toBe(
      '1',
    );

    for (const reply of [accounts('1', '2'), accounts()]) {
      const { provider } = setup([reply]);
      expect(await providerRejection(provider.fetchAccount('t'))).toMatchObject({
        kind: 'PERMISSION',
        code: 'single_account_required',
      });
    }
  });

  it('reconexão e conferência: usa a conta esperada e recusa se ela não foi liberada', async () => {
    const found = setup([accounts('1', '2'), profile('2')]);
    expect((await found.provider.fetchAccount('t', { expectedExternalId: '2' })).externalId).toBe('2');

    const missing = setup([accounts('1')]);
    expect(
      await providerRejection(missing.provider.fetchAccount('t', { expectedExternalId: '2' })),
    ).toMatchObject({ kind: 'AUTH', code: 'expected_account_missing' });
  });

  it('token inválido lança AUTH; resposta sem a lista lança UNKNOWN', async () => {
    const invalid = setup([invalidToken]);
    expect((await providerRejection(invalid.provider.fetchAccount('t'))).kind).toBe('AUTH');
    const malformed = setup([{ json: { id: '9900' } }]);
    expect(await providerRejection(malformed.provider.fetchAccount('t'))).toMatchObject({
      kind: 'UNKNOWN',
      code: 'unexpected_response',
    });
  });
});
