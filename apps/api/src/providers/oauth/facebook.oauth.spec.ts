import { describe, expect, it } from 'vitest';
import { type FakeReplySource, fakeFetch, providerRejection } from '../testing/fake-fetch.js';
import { FACEBOOK_OAUTH_SCOPES, FacebookOAuthProvider } from './facebook.oauth.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'https://octopus.teste/api/v1/oauth/facebook/callback';
const APP_SECRET = 'segredo-do-app-meta';
const GRAPH = 'https://graph.facebook.com/v27.0';

function setup(replies: FakeReplySource = []) {
  const { http, calls } = fakeFetch(replies);
  const provider = new FacebookOAuthProvider({
    appId: 'meta-app-1',
    appSecret: APP_SECRET,
    graphVersion: 'v27.0',
    http,
    now: () => NOW,
  });
  return { provider, calls };
}

const graphError = (code: number, subcode?: number) => ({
  status: 400,
  json: {
    error: { message: 'Erro', type: 'OAuthException', code, error_subcode: subcode, fbtrace_id: 'trace' },
  },
});

const permissions = {
  json: {
    data: [
      { permission: 'pages_show_list', status: 'granted' },
      { permission: 'pages_manage_posts', status: 'granted' },
      { permission: 'read_insights', status: 'declined' },
    ],
  },
};

describe('FacebookOAuthProvider', () => {
  it('monta a URL do Facebook Login com os escopos de publicação e métricas', () => {
    const { provider } = setup();
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, accountHint: 'ignorado' }),
    );

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'meta-app-1',
      redirect_uri: REDIRECT,
      state: 'estado-1',
      response_type: 'code',
      scope:
        'pages_show_list,pages_read_engagement,pages_manage_posts,read_insights,pages_manage_engagement,pages_read_user_content',
    });
    expect(provider.usesPkce).toBe(false);
    expect(provider.scopes).toEqual(FACEBOOK_OAUTH_SCOPES);
    // Onda 6: comentários.
    expect(provider.scopes).toContain('pages_read_user_content');
    expect(provider.scopes).toContain('pages_manage_engagement');
    expect(provider.scopes).toContain('pages_read_engagement');
  });

  it('troca o código, estende para token longo e lê as permissões concedidas', async () => {
    const { provider, calls } = setup([
      { json: { access_token: 'token-curto', token_type: 'bearer', expires_in: 5000 } },
      { json: { access_token: 'token-longo', token_type: 'bearer', expires_in: 5_183_944 } },
      permissions,
    ]);
    const tokens = await provider.exchangeCode({ code: 'codigo-1', redirectUri: REDIRECT });

    const [exchange, longLived, granted] = calls;
    expect(exchange!.method).toBe('GET');
    expect(exchange!.url.origin + exchange!.url.pathname).toBe(`${GRAPH}/oauth/access_token`);
    expect(Object.fromEntries(exchange!.url.searchParams)).toEqual({
      client_id: 'meta-app-1',
      redirect_uri: REDIRECT,
      client_secret: APP_SECRET,
      code: 'codigo-1',
    });
    expect(longLived!.url.origin + longLived!.url.pathname).toBe(`${GRAPH}/oauth/access_token`);
    expect(Object.fromEntries(longLived!.url.searchParams)).toEqual({
      grant_type: 'fb_exchange_token',
      client_id: 'meta-app-1',
      client_secret: APP_SECRET,
      fb_exchange_token: 'token-curto',
    });
    expect(granted!.url.origin + granted!.url.pathname).toBe(`${GRAPH}/me/permissions`);
    expect(granted!.url.searchParams.get('access_token')).toBe('token-longo');
    expect(tokens).toEqual({
      accessToken: 'token-longo',
      refreshToken: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + 5_183_944_000),
      refreshTokenExpiresAt: null,
      scopes: ['pages_show_list', 'pages_manage_posts'],
    });
  });

  it('sem `expires_in` a validade fica nula; se a leitura das permissões falhar, valem as pedidas', async () => {
    const { provider } = setup([
      { json: { access_token: 'token-curto' } },
      { json: { access_token: 'token-longo' } },
      { status: 500, text: 'erro' },
    ]);
    const tokens = await provider.exchangeCode({ code: 'c', redirectUri: REDIRECT });
    expect(tokens.accessTokenExpiresAt).toBeNull();
    expect(tokens.scopes).toEqual([...FACEBOOK_OAUTH_SCOPES]);
  });

  it('código recusado vira AUTH com orientação de reconectar', async () => {
    const { provider } = setup([graphError(100)]);
    const error = await providerRejection(
      provider.exchangeCode({ code: 'codigo-usado', redirectUri: REDIRECT }),
    );
    expect(error).toMatchObject({ kind: 'AUTH', code: '100', httpStatus: 400 });
    expect(error.message).toBe(
      'O Facebook não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.',
    );
    expect(JSON.stringify([error.message, error.cause])).not.toMatch(/codigo-usado|segredo-do-app/);
  });

  it('refresh repete o fb_exchange_token com o token atual', async () => {
    const { provider, calls } = setup([
      { json: { access_token: 'token-renovado', expires_in: 5_184_000 } },
      permissions,
    ]);
    const tokens = await provider.refresh({ accessToken: 'token-longo', refreshToken: null });

    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      grant_type: 'fb_exchange_token',
      client_id: 'meta-app-1',
      client_secret: APP_SECRET,
      fb_exchange_token: 'token-longo',
    });
    expect(tokens).toMatchObject({
      accessToken: 'token-renovado',
      refreshToken: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + 5_184_000_000),
      refreshTokenExpiresAt: null,
    });
  });

  it('refresh lança AUTH quando a rede recusa de vez e preserva falhas passageiras e limites', async () => {
    const expired = setup([graphError(190, 463)]);
    expect(
      await providerRejection(expired.provider.refresh({ accessToken: 't', refreshToken: null })),
    ).toMatchObject({
      kind: 'AUTH',
      code: '190/463',
      message: 'Não foi possível renovar o acesso ao Facebook. Conecte a conta novamente.',
    });

    const refused = setup([graphError(100)]);
    expect(
      (await providerRejection(refused.provider.refresh({ accessToken: 't', refreshToken: null }))).kind,
    ).toBe('AUTH');

    const unstable = setup([graphError(2)]);
    expect(
      (await providerRejection(unstable.provider.refresh({ accessToken: 't', refreshToken: null }))).kind,
    ).toBe('TRANSIENT');

    const limited = setup([graphError(4)]);
    expect(
      (await providerRejection(limited.provider.refresh({ accessToken: 't', refreshToken: null }))).kind,
    ).toBe('RATE_LIMIT');
  });

  it('fetchAccount devolve a pessoa, sem perfis', async () => {
    const { provider, calls } = setup([
      {
        json: {
          id: '1001',
          name: 'Ana Souza',
          picture: { data: { url: 'https://cdn.exemplo/ana.jpg', is_silhouette: false } },
        },
      },
    ]);
    const account = await provider.fetchAccount('token-longo');

    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(`${GRAPH}/me`);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      fields: 'id,name,picture',
      access_token: 'token-longo',
    });
    expect(account).toEqual({
      externalId: '1001',
      displayName: 'Ana Souza',
      username: null,
      avatarUrl: 'https://cdn.exemplo/ana.jpg',
      profiles: [],
    });
  });

  it('fetchAccount com token revogado lança AUTH', async () => {
    const { provider } = setup([graphError(190, 460)]);
    expect((await providerRejection(provider.fetchAccount('t'))).kind).toBe('AUTH');
  });

  it('listPages mapeia cada Página com token próprio, canPublish, categoria, foto e seguidores', async () => {
    const { provider, calls } = setup([
      {
        json: {
          data: [
            {
              id: '501',
              name: 'Padaria Pão Quente',
              access_token: 'token-pagina-501',
              tasks: ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'],
              category: 'Padaria',
              link: 'https://www.facebook.com/padariapaoquente',
              username: 'padariapaoquente',
              followers_count: 3200,
              fan_count: 3100,
              picture: { data: { url: 'https://cdn.exemplo/501.jpg', is_silhouette: false } },
            },
            {
              id: '502',
              name: 'Só Análise',
              access_token: 'token-pagina-502',
              tasks: ['ANALYZE'],
              fan_count: 40,
              picture: { data: { url: 'https://cdn.exemplo/padrao.jpg', is_silhouette: true } },
            },
            { id: '503', name: 'Sem Token' },
            { name: 'sem id é ignorada' },
          ],
          paging: { cursors: { before: 'a', after: 'b' } },
        },
      },
    ]);
    const pages = await provider.listPages('token-longo');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(`${GRAPH}/me/accounts`);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      fields: 'id,name,access_token,tasks,category,link,username,followers_count,fan_count,picture',
      limit: '100',
      access_token: 'token-longo',
    });
    expect(pages).toEqual([
      {
        kind: 'FACEBOOK_PAGE',
        externalId: '501',
        name: 'Padaria Pão Quente',
        username: 'padariapaoquente',
        avatarUrl: 'https://cdn.exemplo/501.jpg',
        url: 'https://www.facebook.com/padariapaoquente',
        followerCount: 3200,
        category: 'Padaria',
        meta: { tasks: ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'] },
        token: { value: 'token-pagina-501', expiresAt: null },
        canPublish: true,
      },
      {
        kind: 'FACEBOOK_PAGE',
        externalId: '502',
        name: 'Só Análise',
        username: null,
        avatarUrl: null,
        url: null,
        followerCount: 40,
        category: null,
        meta: { tasks: ['ANALYZE'] },
        token: { value: 'token-pagina-502', expiresAt: null },
        canPublish: false,
      },
      {
        kind: 'FACEBOOK_PAGE',
        externalId: '503',
        name: 'Sem Token',
        username: null,
        avatarUrl: null,
        url: null,
        followerCount: null,
        category: null,
        meta: { tasks: [] },
        canPublish: false,
      },
    ]);
  });

  it('listPages segue a paginação por cursor até acabar', async () => {
    const { provider, calls } = setup([
      {
        json: {
          data: [{ id: '1', name: 'Um', access_token: 't1', tasks: ['CREATE_CONTENT'] }],
          paging: {
            cursors: { after: 'cursor-2' },
            next: 'https://graph.facebook.com/v27.0/1001/accounts?after=cursor-2',
          },
        },
      },
      {
        json: {
          data: [{ id: '2', name: 'Dois', access_token: 't2', tasks: ['CREATE_CONTENT'] }],
          paging: { cursors: { after: 'cursor-3' } },
        },
      },
    ]);
    const pages = await provider.listPages('token-longo');

    expect(pages.map((page) => page.externalId)).toEqual(['1', '2']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.has('after')).toBe(false);
    expect(calls[1]!.url.searchParams.get('after')).toBe('cursor-2');
  });

  it('listPages recua para a chamada mínima se a rede recusar algum campo opcional', async () => {
    const { provider, calls } = setup([
      graphError(100),
      {
        json: {
          data: [{ id: '1', name: 'Um', access_token: 't1', category: 'Loja', tasks: ['CREATE_CONTENT'] }],
        },
      },
    ]);
    const pages = await provider.listPages('token-longo');

    expect(calls[1]!.url.searchParams.has('fields')).toBe(false);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ externalId: '1', category: 'Loja', canPublish: true, avatarUrl: null });
  });

  it('listPages com token inválido lança AUTH e sem permissão lança PERMISSION', async () => {
    const invalid = setup([graphError(190)]);
    expect((await providerRejection(invalid.provider.listPages('t'))).kind).toBe('AUTH');
    const denied = setup([graphError(200)]);
    expect((await providerRejection(denied.provider.listPages('t'))).kind).toBe('PERMISSION');
  });

  it('checkProfileToken confere o dono do token da Página em /me', async () => {
    const valid = setup([{ json: { id: '501' } }]);
    await expect(
      valid.provider.checkProfileToken({ token: 'token-pagina-501', profileExternalId: '501' }),
    ).resolves.toBeUndefined();
    expect(valid.calls[0]!.url.origin + valid.calls[0]!.url.pathname).toBe(`${GRAPH}/me`);
    expect(Object.fromEntries(valid.calls[0]!.url.searchParams)).toEqual({
      fields: 'id',
      access_token: 'token-pagina-501',
    });

    const revoked = setup([graphError(190, 460)]);
    expect(
      (await providerRejection(revoked.provider.checkProfileToken({ token: 't', profileExternalId: '501' })))
        .kind,
    ).toBe('AUTH');

    const otherPage = setup([{ json: { id: '999' } }]);
    expect(
      await providerRejection(otherPage.provider.checkProfileToken({ token: 't', profileExternalId: '501' })),
    ).toMatchObject({ kind: 'AUTH', code: 'page_token_mismatch' });
  });
});
