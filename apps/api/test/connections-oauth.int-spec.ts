/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { createHash } from 'node:crypto';
import {
  type Block,
  blockListResponseSchema,
  type Connection,
  connectionSchema,
  facebookPagesResponseSchema,
  type Network,
  pageConflictSchema,
} from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../src/config/app-config.js';
import { EphemeralStore } from '../src/infra/redis/ephemeral-store.js';
import { RedisService } from '../src/infra/redis/redis.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import { ConnectionStateService } from '../src/modules/connections/connection-state.service.js';
import {
  CONNECTION_NETWORK_LIMITS,
  ConnectionsService,
} from '../src/modules/connections/connections.service.js';
import { OAuthFlowService } from '../src/modules/connections/oauth-flow.service.js';
import { ProviderError } from '../src/providers/provider.types.js';
import { ACCOUNT_MISMATCH_CODE, SINGLE_ACCOUNT_REQUIRED_CODE } from '../src/providers/oauth/oauth-common.js';
import {
  captureRealtime,
  connectNetwork,
  type ConnectionsTestApp,
  createBlock,
  createConnection,
  createConnectionsTestApp,
  createLoggedUser,
  fakeAccount,
  fakePage,
  fakeTokens,
  inDays,
  type LoggedUser,
  oauthReturn,
  returnParams,
  startOAuth,
  TEST_APP_URL,
  type TestClient,
} from './helpers/index.js';
import { redisKeys } from './infra/support.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';
const SECRET_PATTERN =
  /accessToken|refreshToken|tokenEnc|TokenEnc|at-[a-z]+-\d|rt-[a-z]+-\d|token-da-pagina|codigo-/;

describe('login oficial das redes e conexões', () => {
  let ctx: ConnectionsTestApp;
  let admin: LoggedUser;

  beforeAll(async () => {
    ctx = await createConnectionsTestApp();
    admin = await createLoggedUser(ctx, 'ADMIN');
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => ctx.providers.reset());

  const stateKeys = async (): Promise<string[]> =>
    (await redisKeys(ctx.config.env.REDIS_PREFIX, ctx.config.env.REDIS_URL)).filter((key) =>
      key.includes(':tmp:oauth-state:'),
    );
  const auditRows = (where: { action?: string; entityId?: string; workspaceId?: string }) =>
    ctx.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'asc' },
      select: { action: true, userId: true, workspaceId: true, entity: true, entityId: true, meta: true },
    });
  const blocksOf = async (client: Pick<TestClient, 'get'>): Promise<Block[]> =>
    blockListResponseSchema.parse((await client.get('/blocks').expect(200)).body).items;
  const connectionOf = async (
    client: Pick<TestClient, 'get'>,
    blockId: string,
    network: Network,
  ): Promise<Connection | undefined> =>
    (await blocksOf(client))
      .find((block) => block.id === blockId)
      ?.connections.find((connection) => connection.network === network);
  const authorizePath = (blockId: string, network: string): string =>
    `/blocks/${blockId}/connections/${network}/authorize`;

  // ── Início ────────────────────────────────────────────────────────────────
  describe('início do login (authorize)', () => {
    it('devolve o endereço da rede, guarda o state por 10 minutos e grava o cookie próprio do fluxo', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      const before = await stateKeys();

      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      expect(login.authorizeUrl.origin + login.authorizeUrl.pathname).toBe(
        'https://rede.test/instagram/autorizar',
      );
      expect(login.state.length).toBeGreaterThanOrEqual(43); // 32 bytes aleatórios em base64url
      expect(login.authorizeUrl.searchParams.get('redirect_uri')).toBe(
        `${TEST_APP_URL}/api/v1/oauth/instagram/callback`,
      );
      expect(login.authorizeUrl.searchParams.has('code_challenge')).toBe(false); // Instagram não usa PKCE
      expect(login.authorizeUrl.searchParams.has('login_hint')).toBe(false);

      expect(login.setCookie).toMatch(/^octopus_oauth=[A-Za-z0-9_-]{43,};/);
      expect(login.setCookie).toMatch(/; HttpOnly/i);
      expect(login.setCookie).toMatch(/; SameSite=Lax/i);
      expect(login.setCookie).toMatch(/; Path=\/api\/v1\/oauth\/instagram\/callback(;|$)/);
      expect(login.setCookie).toMatch(/; Max-Age=600(;|$)/);

      const created = (await stateKeys()).filter((key) => !before.includes(key));
      expect(created).toHaveLength(1);
      const key = created[0] as string;
      expect(key).not.toContain(login.state); // a chave é o hash do state
      const redis = ctx.app.get(RedisService).client;
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(590);
      expect(ttl).toBeLessThanOrEqual(600);
      const stored = (await redis.get(key)) as string;
      expect(JSON.parse(stored)).toMatchObject({
        kind: 'connect',
        userId: user.user.id,
        workspaceId: user.workspaceId,
        blockId: block.id,
        network: 'INSTAGRAM',
        connectionId: null,
        codeVerifierEnc: null,
      });
      // O nonce do cookie não fica guardado em claro no servidor.
      expect(stored).not.toContain(login.flowCookie.split('=')[1] as string);

      const again = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      expect(again.state).not.toBe(login.state);
      expect(again.flowCookie).not.toBe(login.flowCookie);
    });

    it('com COOKIE_SECURE (produção) o cookie do fluxo é Secure, com prefixo __Secure- e caminho só do retorno', () => {
      const config = new AppConfig({
        ...ctx.config.env,
        COOKIE_SECURE: true,
        APP_URL: 'https://octopus.exemplo.com',
      });
      const production = new OAuthFlowService(
        ctx.prisma,
        config,
        ctx.providers,
        ctx.cipher,
        ctx.app.get(EphemeralStore),
        ctx.app.get(SessionService),
        ctx.app.get(AuditService),
        ctx.app.get(ConnectionStateService),
        ctx.app.get(ConnectionsService),
      );
      expect(production.flowCookieName).toBe('__Secure-octopus_oauth');
      expect(production.flowCookieOptions('YOUTUBE')).toEqual({
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/api/v1/oauth/youtube/callback',
      });
    });

    it('recusa antes de ir à rede: rede não configurada, bloco que já tem a rede, rede ou bloco inválidos', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'INSTAGRAM' });
      const before = await stateKeys();

      ctx.providers.disable('TIKTOK');
      const unconfigured = await user.client.post(authorizePath(fixture.block.id, 'tiktok')).expect(409);
      expect(unconfigured.body.code).toBe('PROVIDER_NOT_CONFIGURED');
      expect(unconfigured.headers['set-cookie']).toBeUndefined();

      const taken = await user.client.post(authorizePath(fixture.block.id, 'instagram')).expect(409);
      expect(taken.body.code).toBe('NETWORK_ALREADY_CONNECTED');

      expect((await user.client.post(authorizePath(fixture.block.id, 'orkut')).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
      expect((await user.client.post(authorizePath(UNKNOWN_ID, 'instagram')).expect(404)).body.code).toBe(
        'NOT_FOUND',
      );
      // Reconectar uma rede que deixou de estar configurada também é recusado.
      ctx.providers.disable('INSTAGRAM');
      const reconnect = await user.client.post(`/connections/${fixture.account.id}/reconnect`).expect(409);
      expect(reconnect.body.code).toBe('PROVIDER_NOT_CONFIGURED');

      expect(await stateKeys()).toEqual(before);
      for (const network of ['INSTAGRAM', 'TIKTOK'] as const) {
        expect(ctx.providers.of(network).calls.buildAuthorizeUrl).toEqual([]);
      }
    });
  });

  // ── Fluxo completo ────────────────────────────────────────────────────────
  describe('fluxo completo: authorize → retorno', () => {
    it('Instagram: cria a conexão com seu perfil, tokens cifrados, auditoria e aviso em tempo real', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId, { name: 'Marca X' });
      const provider = ctx.providers.of('INSTAGRAM');
      provider.account = fakeAccount('INSTAGRAM', {
        externalId: 'ig-17841400000',
        displayName: 'Marca X Oficial',
        username: 'marcax',
        // Um provedor desatento mandando segredo nos dados extras: não pode chegar ao banco.
        meta: {
          accountType: 'BUSINESS',
          access_token: 'at-instagram-vazado',
          nested: { pageToken: 'x', ok: 1 },
        },
      });
      provider.tokens = fakeTokens('INSTAGRAM', {
        accessToken: 'at-instagram-777',
        scopes: ['basic', 'publish'],
      });
      const realtime = await captureRealtime(ctx);

      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const back = await oauthReturn(
        ctx,
        'instagram',
        { state: login.state, code: 'codigo-ig-1' },
        login.flowCookie,
      );

      expect(back.status).toBe(302);
      expect(back.headers['location']).toBe(
        `${TEST_APP_URL}/conexoes?bloco=${block.id}&rede=instagram&resultado=ok`,
      );
      expect(back.text).not.toMatch(SECRET_PATTERN);
      // O cookie do fluxo serve a um retorno só: volta apagado.
      expect(String(back.headers['set-cookie'])).toMatch(/octopus_oauth=;.*Expires=Thu, 01 Jan 1970/);
      expect(provider.calls.exchangeCode).toEqual([
        { code: 'codigo-ig-1', redirectUri: `${TEST_APP_URL}/api/v1/oauth/instagram/callback` },
      ]);
      expect(provider.calls.fetchAccount).toEqual(['at-instagram-777']);

      const event = await realtime.waitFor((item) => item.type === 'connection.updated');
      realtime.stop();
      expect(event).toMatchObject({ workspaceId: user.workspaceId, blockId: block.id, network: 'INSTAGRAM' });
      expect(JSON.stringify(realtime.events)).not.toMatch(SECRET_PATTERN);

      const listed = await user.client.get('/blocks').expect(200);
      expect(JSON.stringify(listed.body)).not.toMatch(SECRET_PATTERN);
      const connection = connectionSchema.parse(listed.body.items[0].connections[0]);
      expect(connection).toMatchObject({
        blockId: block.id,
        network: 'INSTAGRAM',
        displayName: 'Marca X Oficial',
        username: 'marcax',
        status: 'ACTIVE',
        statusReason: null,
        scopes: ['basic', 'publish'],
        reconnectBy: null,
      });
      expect(connection.lastCheckedAt).not.toBeNull();
      expect(connection.profiles).toHaveLength(1);
      expect(connection.profiles[0]).toMatchObject({
        kind: 'INSTAGRAM_ACCOUNT',
        network: 'INSTAGRAM',
        connectionId: connection.id,
        blockId: block.id,
        blockName: 'Marca X',
        connected: true,
        enabled: true,
        status: 'ACTIVE',
        destinations: ['INSTAGRAM_REELS'],
      });

      const row = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: connection.id } });
      expect(row).toMatchObject({
        workspaceId: user.workspaceId,
        externalId: 'ig-17841400000',
        connectedById: user.user.id,
        refreshTokenEnc: null,
        refreshTokenExpiresAt: null,
      });
      expect(row.accessTokenEnc).toMatch(/^v1\./);
      expect(row.accessTokenEnc).not.toContain('at-instagram-777');
      expect(ctx.cipher.decrypt(row.accessTokenEnc)).toBe('at-instagram-777');
      expect(row.accessTokenExpiresAt?.getTime()).toBe(provider.tokens.accessTokenExpiresAt?.getTime());
      expect(row.lastRefreshedAt).toBeInstanceOf(Date);
      expect(row.meta).toEqual({ accountType: 'BUSINESS', nested: { ok: 1 } });

      const audit = await auditRows({ action: 'connection.created', entityId: connection.id });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        userId: user.user.id,
        workspaceId: user.workspaceId,
        entity: 'connection',
      });
      expect(audit[0]?.meta).toMatchObject({ network: 'INSTAGRAM', blockId: block.id, profiles: 1 });
      expect(JSON.stringify(await auditRows({ workspaceId: user.workspaceId }))).not.toMatch(SECRET_PATTERN);
    });

    it('TikTok: usa PKCE (S256), guarda o refresh token cifrado e informa o prazo de reconexão', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      const provider = ctx.providers.of('TIKTOK');
      const reconnectBy = inDays(180);
      provider.tokens = fakeTokens('TIKTOK', {
        accessToken: 'at-tiktok-1',
        refreshToken: 'rt-tiktok-1',
        refreshTokenExpiresAt: reconnectBy,
      });

      const login = await startOAuth(user.client, authorizePath(block.id, 'tiktok'));
      const challenge = login.authorizeUrl.searchParams.get('code_challenge');
      expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const back = await oauthReturn(
        ctx,
        'tiktok',
        { state: login.state, code: 'codigo-tt' },
        login.flowCookie,
      );
      expect(returnParams(back)).toMatchObject({
        status: '302',
        rede: 'tiktok',
        resultado: 'ok',
        bloco: block.id,
      });

      const exchange = provider.calls.exchangeCode[0];
      expect(exchange?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
      expect(
        createHash('sha256')
          .update(exchange?.codeVerifier as string)
          .digest('base64url'),
      ).toBe(challenge);

      const connection = (await connectionOf(user.client, block.id, 'TIKTOK')) as Connection;
      expect(connection.reconnectBy).toBe(reconnectBy.toISOString());
      expect(connection.profiles[0]).toMatchObject({
        kind: 'TIKTOK_ACCOUNT',
        destinations: ['TIKTOK_VIDEO'],
      });
      const row = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: connection.id } });
      expect(row.refreshTokenEnc).toMatch(/^v1\./);
      expect(ctx.cipher.decrypt(row.refreshTokenEnc as string)).toBe('rt-tiktok-1');
      expect(ctx.cipher.decrypt(row.accessTokenEnc)).toBe('at-tiktok-1');
    });

    it('YouTube: o canal é um perfil só e aceita os dois destinos (vídeo e Shorts)', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      expect(await connectNetwork(ctx, user.client, block.id, 'YOUTUBE')).toMatchObject({ resultado: 'ok' });
      const connection = (await connectionOf(user.client, block.id, 'YOUTUBE')) as Connection;
      expect(connection.reconnectBy).toBeNull(); // o refresh token do YouTube não tem prazo fixo
      expect(connection.profiles).toHaveLength(1);
      expect(connection.profiles[0]).toMatchObject({
        kind: 'YOUTUBE_CHANNEL',
        destinations: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      });
      const profiles = await user.client.get('/profiles').query({ network: 'YOUTUBE' }).expect(200);
      expect(profiles.body.items).toHaveLength(1);
    });

    it('um bloco reúne as quatro redes; ADMIN conecta na área escolhida pelo cabeçalho', async () => {
      const owner = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, owner.workspaceId);
      const scoped = admin.client.inWorkspace(owner.workspaceId);
      // Sem o cabeçalho o bloco não é da área do ADMIN.
      await admin.client.post(authorizePath(block.id, 'instagram')).expect(404);
      for (const network of ['INSTAGRAM', 'TIKTOK', 'YOUTUBE', 'FACEBOOK'] as const) {
        expect(await connectNetwork(ctx, scoped, block.id, network)).toMatchObject({ resultado: 'ok' });
      }
      const [listed] = await blocksOf(owner.client);
      expect(listed?.connections.map((connection) => connection.network)).toEqual([
        'FACEBOOK',
        'INSTAGRAM',
        'TIKTOK',
        'YOUTUBE',
      ]);
      const rows = await ctx.prisma.socialAccount.findMany({ where: { blockId: block.id } });
      for (const row of rows) {
        expect(row.workspaceId).toBe(owner.workspaceId);
        expect(row.connectedById).toBe(admin.user.id);
      }
    });
  });

  // ── Segurança do retorno ──────────────────────────────────────────────────
  describe('segurança do retorno', () => {
    let user: LoggedUser;
    let block: Block;

    beforeAll(async () => {
      user = await createLoggedUser(ctx, 'CLIENT');
      const row = await createBlock(ctx, user.workspaceId);
      block = (await blocksOf(user.client)).find((item) => item.id === row.id) as Block;
    });

    const nothingConnected = async (): Promise<void> => {
      expect(await ctx.prisma.socialAccount.count({ where: { workspaceId: user.workspaceId } })).toBe(0);
    };
    const expectInvalid = (response: { status: number; headers: Record<string, unknown> }): void => {
      const params = returnParams(response);
      expect(params).toMatchObject({
        status: '302',
        origin: TEST_APP_URL,
        path: '/conexoes',
        resultado: 'erro',
        codigo: 'OAUTH_STATE_INVALID',
      });
      // Sem confirmar quem iniciou, o bloco não vai na URL.
      expect(params['bloco']).toBeUndefined();
    };

    it('state inexistente, ausente ou de rede desconhecida: OAUTH_STATE_INVALID, sempre por redirecionamento', async () => {
      expectInvalid(await oauthReturn(ctx, 'instagram', { state: 'nunca-emitido', code: 'codigo-x' }));
      expectInvalid(await oauthReturn(ctx, 'instagram', { code: 'codigo-x' }));
      expectInvalid(await oauthReturn(ctx, 'instagram', {}));
      const unknownNetwork = await oauthReturn(ctx, 'orkut', { state: 'x', code: 'codigo-x' });
      expectInvalid(unknownNetwork);
      expect(returnParams(unknownNetwork)['rede']).toBeUndefined();
      expect(ctx.providers.of('INSTAGRAM').calls.exchangeCode).toEqual([]);
      await nothingConnected();
    });

    it('state é de uso único: o segundo retorno com o mesmo state é recusado', async () => {
      const other = await createLoggedUser(ctx, 'CLIENT');
      const otherBlock = await createBlock(ctx, other.workspaceId);
      const login = await startOAuth(other.client, authorizePath(otherBlock.id, 'instagram'));
      const params = { state: login.state, code: 'codigo-1' };
      expect(returnParams(await oauthReturn(ctx, 'instagram', params, login.flowCookie))).toMatchObject({
        resultado: 'ok',
      });
      expectInvalid(await oauthReturn(ctx, 'instagram', params, login.flowCookie));
      expect(ctx.providers.of('INSTAGRAM').calls.exchangeCode).toHaveLength(1);
      expect(await ctx.prisma.socialAccount.count({ where: { workspaceId: other.workspaceId } })).toBe(1);
    });

    it('state emitido para outra rede é recusado (e consumido)', async () => {
      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const params = { state: login.state, code: 'codigo-1' };
      expectInvalid(await oauthReturn(ctx, 'tiktok', params, login.flowCookie));
      expectInvalid(await oauthReturn(ctx, 'instagram', params, login.flowCookie));
      await nothingConnected();
      const rejected = await auditRows({ action: 'connection.oauth_rejected', entityId: block.id });
      expect(rejected.at(-1)).toMatchObject({ userId: user.user.id, workspaceId: user.workspaceId });
      expect(rejected.at(-1)?.meta).toMatchObject({ errorCode: 'OAUTH_STATE_INVALID', network: 'TIKTOK' });
    });

    it('state vencido é recusado', async () => {
      const before = await stateKeys();
      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const [key] = (await stateKeys()).filter((item) => !before.includes(item));
      // Em vez de esperar os 10 minutos, o prazo da chave é encurtado no Redis.
      await ctx.app.get(RedisService).client.pexpire(key as string, 1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expectInvalid(
        await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo-1' }, login.flowCookie),
      );
      await nothingConnected();
    });

    it('cookie do fluxo ausente ou diferente: o retorno veio de outro navegador', async () => {
      const first = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      expectInvalid(await oauthReturn(ctx, 'instagram', { state: first.state, code: 'codigo-1' }));

      const second = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const third = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      // O state de um login com o cookie de OUTRO login (mesmo usuário, outro navegador).
      expectInvalid(
        await oauthReturn(ctx, 'instagram', { state: second.state, code: 'codigo-1' }, third.flowCookie),
      );
      expectInvalid(
        await oauthReturn(
          ctx,
          'instagram',
          { state: third.state, code: 'codigo-1' },
          'octopus_oauth=valor-forjado',
        ),
      );
      expect(ctx.providers.of('INSTAGRAM').calls.exchangeCode).toEqual([]);
      await nothingConnected();
    });

    it.each([
      ['revogada (logout)', { revokedAt: new Date() }],
      ['vencida', { expiresAt: new Date(Date.now() - 1_000) }],
    ])('sessão %s antes do retorno: recusado', async (_label, change) => {
      const victim = await createLoggedUser(ctx, 'CLIENT');
      const victimBlock = await createBlock(ctx, victim.workspaceId);
      const login = await startOAuth(victim.client, authorizePath(victimBlock.id, 'instagram'));
      await ctx.prisma.session.updateMany({ where: { userId: victim.user.id }, data: change });
      expectInvalid(
        await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo-1' }, login.flowCookie),
      );
      expect(ctx.providers.of('INSTAGRAM').calls.exchangeCode).toEqual([]);
      expect(await ctx.prisma.socialAccount.count({ where: { workspaceId: victim.workspaceId } })).toBe(0);
    });

    it('usuário bloqueado antes do retorno: recusado', async () => {
      const victim = await createLoggedUser(ctx, 'CLIENT');
      const victimBlock = await createBlock(ctx, victim.workspaceId);
      const login = await startOAuth(victim.client, authorizePath(victimBlock.id, 'instagram'));
      await ctx.prisma.user.update({ where: { id: victim.user.id }, data: { status: 'BLOCKED' } });
      expectInvalid(
        await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo-1' }, login.flowCookie),
      );
    });

    it('o usuário negou o acesso na rede: OAUTH_DENIED, nada é criado e a rede não é chamada', async () => {
      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const back = await oauthReturn(
        ctx,
        'instagram',
        { state: login.state, error: 'access_denied', error_description: 'The user denied your request' },
        login.flowCookie,
      );
      expect(back.headers['location']).toBe(
        `${TEST_APP_URL}/conexoes?bloco=${block.id}&rede=instagram&resultado=erro&codigo=OAUTH_DENIED`,
      );
      expect(ctx.providers.of('INSTAGRAM').calls.exchangeCode).toEqual([]);
      await nothingConnected();
      const failed = await auditRows({ action: 'connection.oauth_failed', entityId: block.id });
      expect(failed.at(-1)?.meta).toMatchObject({ errorCode: 'OAUTH_DENIED', network: 'INSTAGRAM' });

      // Sem `code` e sem `error`: retorno inválido.
      const again = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const noCode = returnParams(
        await oauthReturn(ctx, 'instagram', { state: again.state }, again.flowCookie),
      );
      expect(noCode).toMatchObject({ resultado: 'erro', codigo: 'OAUTH_STATE_INVALID' });
    });

    it('erro da rede vira PROVIDER_ERROR (ou CONNECTION_EXPIRED) só com o código na URL; o detalhe vai para a auditoria sem segredos', async () => {
      const provider = ctx.providers.of('INSTAGRAM');
      provider.failNext(
        'exchangeCode',
        new ProviderError('TRANSIENT', 'A rede não aceitou o código codigo-secreto-123 agora.', {
          code: '503',
        }),
      );
      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const back = await oauthReturn(
        ctx,
        'instagram',
        { state: login.state, code: 'codigo-secreto-123' },
        login.flowCookie,
      );
      expect(back.headers['location']).toBe(
        `${TEST_APP_URL}/conexoes?bloco=${block.id}&rede=instagram&resultado=erro&codigo=PROVIDER_ERROR`,
      );
      expect(back.text).not.toContain('codigo-secreto-123');
      const failed = (await auditRows({ action: 'connection.oauth_failed', entityId: block.id })).at(-1);
      expect(failed?.meta).toMatchObject({ errorCode: 'PROVIDER_ERROR' });
      const detail = (failed?.meta as { detail: string }).detail;
      expect(detail).toContain('TRANSIENT [503]');
      expect(detail).toContain('[omitido]');
      expect(detail).not.toContain('codigo-secreto-123');

      provider.tokens = fakeTokens('INSTAGRAM', { accessToken: 'at-instagram-recusado' });
      provider.failNext('fetchAccount', new ProviderError('AUTH', 'Token at-instagram-recusado inválido.'));
      const second = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const expired = returnParams(
        await oauthReturn(ctx, 'instagram', { state: second.state, code: 'codigo-2' }, second.flowCookie),
      );
      expect(expired).toMatchObject({ resultado: 'erro', codigo: 'CONNECTION_EXPIRED', bloco: block.id });
      const last = (await auditRows({ action: 'connection.oauth_failed', entityId: block.id })).at(-1);
      expect(JSON.stringify(last?.meta)).not.toContain('at-instagram-recusado');

      // Erro inesperado (defeito nosso ou do provedor): INTERNAL_ERROR, ainda por redirecionamento.
      provider.failNext('exchangeCode', new Error('explodiu'));
      const third = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      const internal = await oauthReturn(
        ctx,
        'instagram',
        { state: third.state, code: 'codigo-3' },
        third.flowCookie,
      );
      expect(returnParams(internal)).toMatchObject({
        status: '302',
        resultado: 'erro',
        codigo: 'INTERNAL_ERROR',
      });
      await nothingConnected();
    });

    it('a rede deixou de estar configurada entre o início e o retorno: PROVIDER_NOT_CONFIGURED', async () => {
      const login = await startOAuth(user.client, authorizePath(block.id, 'instagram'));
      ctx.providers.disable('INSTAGRAM');
      const back = await oauthReturn(
        ctx,
        'instagram',
        { state: login.state, code: 'codigo-1' },
        login.flowCookie,
      );
      expect(returnParams(back)).toMatchObject({ resultado: 'erro', codigo: 'PROVIDER_NOT_CONFIGURED' });
      await nothingConnected();
    });
  });

  // ── Regras ────────────────────────────────────────────────────────────────
  describe('regras de conexão', () => {
    it('a mesma conta não entra em dois blocos da área (mas pode estar em outra área)', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const other = await createLoggedUser(ctx, 'CLIENT');
      const [first, second] = [
        await createBlock(ctx, user.workspaceId),
        await createBlock(ctx, user.workspaceId),
      ];
      const otherBlock = await createBlock(ctx, other.workspaceId);
      ctx.providers.of('INSTAGRAM').account = fakeAccount('INSTAGRAM', { externalId: 'ig-compartilhada' });

      expect(await connectNetwork(ctx, user.client, first.id, 'INSTAGRAM')).toMatchObject({
        resultado: 'ok',
      });
      expect(await connectNetwork(ctx, user.client, second.id, 'INSTAGRAM')).toMatchObject({
        resultado: 'erro',
        codigo: 'ACCOUNT_IN_ANOTHER_BLOCK',
        bloco: second.id,
      });
      expect(await connectNetwork(ctx, other.client, otherBlock.id, 'INSTAGRAM')).toMatchObject({
        resultado: 'ok',
      });
      expect(await ctx.prisma.socialAccount.count({ where: { externalId: 'ig-compartilhada' } })).toBe(2);
      expect(await connectionOf(user.client, second.id, 'INSTAGRAM')).toBeUndefined();
    });

    it('dois logins da mesma rede no mesmo bloco: o segundo retorno recebe NETWORK_ALREADY_CONNECTED', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      const first = await startOAuth(user.client, authorizePath(block.id, 'tiktok'));
      const second = await startOAuth(user.client, authorizePath(block.id, 'tiktok'));
      ctx.providers.of('TIKTOK').account = fakeAccount('TIKTOK', { externalId: 'tt-a' });
      const ok = await oauthReturn(ctx, 'tiktok', { state: first.state, code: 'codigo-1' }, first.flowCookie);
      expect(returnParams(ok)).toMatchObject({ resultado: 'ok' });
      ctx.providers.of('TIKTOK').account = fakeAccount('TIKTOK', { externalId: 'tt-b' });
      const late = await oauthReturn(
        ctx,
        'tiktok',
        { state: second.state, code: 'codigo-2' },
        second.flowCookie,
      );
      expect(returnParams(late)).toMatchObject({ resultado: 'erro', codigo: 'NETWORK_ALREADY_CONNECTED' });
      expect(await ctx.prisma.socialAccount.count({ where: { blockId: block.id } })).toBe(1);
    });

    it('reconectar com a MESMA conta reativa a conexão, troca os tokens e mantém o perfil', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        externalId: 'tt-conta-1',
        status: 'EXPIRED',
        statusReason: 'O acesso ao TikTok expirou ou foi revogado. Reconecte a conta.',
      });
      const provider = ctx.providers.of('TIKTOK');
      provider.account = fakeAccount('TIKTOK', { externalId: 'tt-conta-1', displayName: 'Nome Novo' });
      provider.tokens = fakeTokens('TIKTOK', {
        accessToken: 'at-tiktok-novo',
        refreshToken: 'rt-tiktok-novo',
      });
      const realtime = await captureRealtime(ctx);

      const login = await startOAuth(user.client, `/connections/${fixture.account.id}/reconnect`);
      expect(login.authorizeUrl.searchParams.get('login_hint')).toBe('tt-conta-1'); // accountHint
      expect(login.setCookie).toMatch(/; Path=\/api\/v1\/oauth\/tiktok\/callback(;|$)/);
      const back = await oauthReturn(
        ctx,
        'tiktok',
        { state: login.state, code: 'codigo-1' },
        login.flowCookie,
      );
      expect(returnParams(back)).toMatchObject({ resultado: 'ok', bloco: fixture.block.id, rede: 'tiktok' });
      await realtime.waitFor((event) => event.type === 'connection.updated' && event.network === 'TIKTOK');
      realtime.stop();

      const connection = (await connectionOf(user.client, fixture.block.id, 'TIKTOK')) as Connection;
      expect(connection).toMatchObject({
        id: fixture.account.id,
        status: 'ACTIVE',
        statusReason: null,
        displayName: 'Nome Novo',
      });
      expect(connection.profiles.map((profile) => profile.id)).toEqual([fixture.profile.id]);
      expect(connection.profiles[0]).toMatchObject({ status: 'ACTIVE', statusReason: null, connected: true });
      const row = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: fixture.account.id } });
      expect(ctx.cipher.decrypt(row.accessTokenEnc)).toBe('at-tiktok-novo');
      expect(ctx.cipher.decrypt(row.refreshTokenEnc as string)).toBe('rt-tiktok-novo');
      expect(row.connectedById).toBe(user.user.id);
      expect(
        await auditRows({ action: 'connection.reconnected', entityId: fixture.account.id }),
      ).toHaveLength(1);
    });

    it('login que libera várias contas: informa as já conhecidas à rede e traduz a recusa para a tela', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const stranger = await createLoggedUser(ctx, 'CLIENT');
      const network = 'INSTAGRAM' as const;
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network,
        externalId: 'ig-ja-conectada',
      });
      // Conta de outra área: não pode aparecer entre as conhecidas.
      await createConnection(ctx, {
        workspaceId: stranger.workspaceId,
        network,
        externalId: 'ig-de-outra-area',
      });
      const block = await createBlock(ctx, user.workspaceId);
      const provider = ctx.providers.of(network);

      provider.failNext(
        'fetchAccount',
        new ProviderError('PERMISSION', 'Mais de uma conta.', { code: SINGLE_ACCOUNT_REQUIRED_CODE }),
      );
      expect(await connectNetwork(ctx, user.client, block.id, network)).toMatchObject({
        resultado: 'erro',
        codigo: 'SINGLE_ACCOUNT_REQUIRED',
      });
      expect(await connectionOf(user.client, block.id, network)).toBeUndefined();

      provider.failNext(
        'fetchAccount',
        new ProviderError('AUTH', 'Conta não liberada.', { code: ACCOUNT_MISMATCH_CODE }),
      );
      const login = await startOAuth(user.client, `/connections/${fixture.account.id}/reconnect`);
      expect(
        returnParams(
          await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo-1' }, login.flowCookie),
        ),
      ).toMatchObject({ resultado: 'erro', codigo: 'CONFLICT' });
      expect(provider.calls.accountHints).toEqual([
        { connectedExternalIds: ['ig-ja-conectada'] },
        { expectedExternalId: 'ig-ja-conectada' },
      ]);
    });

    it('reconectar com OUTRA conta é recusado e nada muda', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
        externalId: 'ig-original',
        status: 'EXPIRED',
      });
      const elsewhere = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
        externalId: 'ig-de-outro-bloco',
      });
      const provider = ctx.providers.of('INSTAGRAM');
      const reconnect = async (externalId: string): Promise<Record<string, string>> => {
        provider.account = fakeAccount('INSTAGRAM', { externalId });
        const login = await startOAuth(user.client, `/connections/${fixture.account.id}/reconnect`);
        return returnParams(
          await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo-1' }, login.flowCookie),
        );
      };
      expect(await reconnect('ig-desconhecida')).toMatchObject({ resultado: 'erro', codigo: 'CONFLICT' });
      expect(await reconnect('ig-de-outro-bloco')).toMatchObject({
        resultado: 'erro',
        codigo: 'ACCOUNT_IN_ANOTHER_BLOCK',
      });
      const row = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: fixture.account.id } });
      expect(row).toMatchObject({
        status: 'EXPIRED',
        externalId: 'ig-original',
        accessTokenEnc: fixture.account.accessTokenEnc,
      });
      const other = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: elsewhere.account.id } });
      expect(other.accessTokenEnc).toBe(elsewhere.account.accessTokenEnc);
      expect((await user.client.post(`/connections/${UNKNOWN_ID}/reconnect`).expect(404)).body.code).toBe(
        'NOT_FOUND',
      );
    });

    it('desconectar apaga os tokens e mantém o perfil desligado; reconectar reaproveita o MESMO perfil', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId, { name: 'Primeiro' });
      const provider = ctx.providers.of('INSTAGRAM');
      provider.account = fakeAccount('INSTAGRAM', { externalId: 'ig-vai-e-volta' });
      provider.tokens = fakeTokens('INSTAGRAM', { accessToken: 'at-instagram-antigo' });
      await connectNetwork(ctx, user.client, block.id, 'INSTAGRAM');
      const connection = (await connectionOf(user.client, block.id, 'INSTAGRAM')) as Connection;
      const profileId = connection.profiles[0]?.id as string;
      await user.client.patch(`/profiles/${profileId}`).send({ enabled: false }).expect(200);
      const realtime = await captureRealtime(ctx);

      await user.client.delete(`/connections/${connection.id}`).expect(204);

      await realtime.waitFor((event) => event.type === 'connection.updated' && event.blockId === block.id);
      realtime.stop();
      expect(await ctx.prisma.socialAccount.findUnique({ where: { id: connection.id } })).toBeNull();
      const detached = await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profileId } });
      expect(detached).toMatchObject({ blockId: null, socialAccountId: null, tokenEnc: null });
      expect(detached.removedAt).toBeInstanceOf(Date);
      expect(provider.calls.revoke).toEqual([{ accessToken: 'at-instagram-antigo', refreshToken: null }]);
      expect((await auditRows({ action: 'connection.removed', entityId: connection.id }))[0]).toMatchObject({
        userId: user.user.id,
        workspaceId: user.workspaceId,
      });
      expect(await connectionOf(user.client, block.id, 'INSTAGRAM')).toBeUndefined();
      expect((await user.client.get('/profiles').expect(200)).body.items).toEqual([]);
      const history = await user.client.get('/profiles').query({ onlyAvailable: 'false' }).expect(200);
      expect(history.body.items).toHaveLength(1);
      expect(history.body.items[0]).toMatchObject({
        id: profileId,
        connected: false,
        blockId: null,
        connectionId: null,
      });
      expect((await user.client.delete(`/connections/${connection.id}`).expect(404)).body.code).toBe(
        'NOT_FOUND',
      );

      // A mesma conta volta em OUTRO bloco: é a mesma linha de perfil, ligada de novo.
      const second = await createBlock(ctx, user.workspaceId, { name: 'Segundo' });
      expect(await connectNetwork(ctx, user.client, second.id, 'INSTAGRAM')).toMatchObject({
        resultado: 'ok',
      });
      const again = (await connectionOf(user.client, second.id, 'INSTAGRAM')) as Connection;
      expect(again.id).not.toBe(connection.id);
      expect(again.profiles.map((profile) => profile.id)).toEqual([profileId]);
      expect(again.profiles[0]).toMatchObject({ connected: true, enabled: true, blockName: 'Segundo' });
      const reattached = await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profileId } });
      expect(reattached).toMatchObject({ blockId: second.id, socialAccountId: again.id, removedAt: null });
      expect(await ctx.prisma.profile.count({ where: { workspaceId: user.workspaceId } })).toBe(1);
    });

    it('desconectar não revoga na rede quando a mesma conta segue conectada em outra área; falha na revogação não impede', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const other = await createLoggedUser(ctx, 'CLIENT');
      const mine = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'YOUTUBE',
        externalId: 'canal-1',
      });
      await createConnection(ctx, {
        workspaceId: other.workspaceId,
        network: 'YOUTUBE',
        externalId: 'canal-1',
      });
      await user.client.delete(`/connections/${mine.account.id}`).expect(204);
      expect(ctx.providers.of('YOUTUBE').calls.revoke).toEqual([]);

      const tiktok = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'TIKTOK' });
      ctx.providers.of('TIKTOK').failAlways('revoke', new ProviderError('TRANSIENT', 'Rede fora do ar'));
      await user.client.delete(`/connections/${tiktok.account.id}`).expect(204);
      expect(ctx.providers.of('TIKTOK').calls.revoke).toEqual([
        { accessToken: tiktok.tokens.accessToken, refreshToken: tiktok.tokens.refreshToken },
      ]);
      expect(await ctx.prisma.socialAccount.findUnique({ where: { id: tiktok.account.id } })).toBeNull();
    });
  });

  // ── Facebook ──────────────────────────────────────────────────────────────
  describe('Facebook: fanpages (RF-17, RN-02)', () => {
    const pagesPath = (connectionId: string): string => `/connections/${connectionId}/facebook-pages`;

    async function connectFacebook(
      user: LoggedUser,
      name?: string,
    ): Promise<{ block: { id: string }; connection: Connection }> {
      const block = await createBlock(ctx, user.workspaceId, name ? { name } : {});
      ctx.providers.of('FACEBOOK').account = fakeAccount('FACEBOOK');
      expect(await connectNetwork(ctx, user.client, block.id, 'FACEBOOK')).toMatchObject({ resultado: 'ok' });
      return { block, connection: (await connectionOf(user.client, block.id, 'FACEBOOK')) as Connection };
    }

    it('a conexão nasce sem perfis; lista as fanpages da conta; escolhe, troca e desliga', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const provider = ctx.providers.of('FACEBOOK');
      const [p1, p2, p3] = [
        fakePage('pg-1', { name: 'Padaria' }),
        fakePage('pg-2', { name: 'Açougue' }),
        fakePage('pg-3'),
      ];
      provider.pages = [p1, p2, p3];
      const { block, connection } = await connectFacebook(user, 'Bairro');
      expect(connection.profiles).toEqual([]);
      expect(connection.reconnectBy).toBeNull();
      expect(await ctx.prisma.profile.count({ where: { workspaceId: user.workspaceId } })).toBe(0);
      const accountToken = ctx.providers.of('FACEBOOK').tokens.accessToken;

      const listed = await user.client.get(pagesPath(connection.id)).expect(200);
      expect(JSON.stringify(listed.body)).not.toMatch(SECRET_PATTERN);
      const options = facebookPagesResponseSchema.parse(listed.body);
      expect(options.max).toBe(5);
      expect(options.items.map((item) => item.name)).toEqual(['Açougue', 'Fanpage pg-3', 'Padaria']);
      for (const item of options.items) {
        expect(item).toMatchObject({ selected: false, inOtherBlock: null, canPublish: true });
      }
      expect(provider.calls.listPages).toEqual([accountToken]);

      const realtime = await captureRealtime(ctx);
      const chosen = await user.client
        .put(pagesPath(connection.id))
        .send({ pageIds: ['pg-1', 'pg-2'] })
        .expect(200);
      await realtime.waitFor((event) => event.type === 'connection.updated' && event.network === 'FACEBOOK');
      realtime.stop();
      expect(JSON.stringify(chosen.body)).not.toMatch(SECRET_PATTERN);
      const withPages = connectionSchema.parse(chosen.body);
      expect(withPages.profiles.map((profile) => profile.name)).toEqual(['Açougue', 'Padaria']);
      for (const profile of withPages.profiles) {
        expect(profile).toMatchObject({
          kind: 'FACEBOOK_PAGE',
          blockId: block.id,
          blockName: 'Bairro',
          connectionId: connection.id,
          connected: true,
          enabled: true,
          destinations: ['FACEBOOK_REELS'],
        });
      }
      const rows = await ctx.prisma.profile.findMany({ where: { socialAccountId: connection.id } });
      const byExternal = new Map(rows.map((row) => [row.externalId, row]));
      // Quem publica é o token de cada Página, guardado cifrado no perfil.
      expect(byExternal.get('pg-1')?.tokenEnc).toMatch(/^v1\./);
      expect(ctx.cipher.decrypt(byExternal.get('pg-1')?.tokenEnc as string)).toBe(p1.token?.value);
      expect(ctx.cipher.decrypt(byExternal.get('pg-2')?.tokenEnc as string)).toBe(p2.token?.value);
      const audit = await auditRows({ action: 'connection.pages_selected', entityId: connection.id });
      expect(audit[0]?.meta).toMatchObject({ total: 2, removed: [] });
      expect(JSON.stringify(audit)).not.toMatch(SECRET_PATTERN);

      const after = facebookPagesResponseSchema.parse(
        (await user.client.get(pagesPath(connection.id)).expect(200)).body,
      );
      expect(
        after.items
          .filter((item) => item.selected)
          .map((item) => item.externalId)
          .sort(),
      ).toEqual(['pg-1', 'pg-2']);

      // Lista COMPLETA nova: pg-1 sai (fica só como histórico), pg-2 continua com o mesmo id, pg-3 entra.
      const replaced = await user.client
        .put(pagesPath(connection.id))
        .send({ pageIds: ['pg-2', 'pg-3'] })
        .expect(200);
      expect(connectionSchema.parse(replaced.body).profiles.map((profile) => profile.id)).toContain(
        byExternal.get('pg-2')?.id,
      );
      const gone = await ctx.prisma.profile.findUniqueOrThrow({
        where: { id: byExternal.get('pg-1')?.id as string },
      });
      expect(gone).toMatchObject({ blockId: null, socialAccountId: null, tokenEnc: null });
      expect(gone.removedAt).toBeInstanceOf(Date);
      expect(
        (await user.client.get('/profiles').query({ network: 'FACEBOOK' }).expect(200)).body.items,
      ).toHaveLength(2);

      // Lista vazia desliga todas; a conexão continua.
      const none = await user.client.put(pagesPath(connection.id)).send({ pageIds: [] }).expect(200);
      expect(none.body.profiles).toEqual([]);
      expect(none.body.status).toBe('ACTIVE');
      // Escolher de novo reaproveita a mesma linha de perfil.
      const back = await user.client
        .put(pagesPath(connection.id))
        .send({ pageIds: ['pg-1'] })
        .expect(200);
      expect(back.body.profiles[0].id).toBe(gone.id);
      expect(await ctx.prisma.profile.count({ where: { workspaceId: user.workspaceId } })).toBe(3);
    });

    it('limite de 5 fanpages (TOO_MANY_PAGES), lista repetida, página fora da conta e página sem permissão', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const provider = ctx.providers.of('FACEBOOK');
      provider.pages = [
        ...Array.from({ length: 6 }, (_, index) => fakePage(`lim-${index + 1}`)),
        fakePage('sem-permissao', { canPublish: false }),
        fakePage('sem-token', { token: undefined }),
      ];
      const { connection } = await connectFacebook(user);
      const put = (pageIds: unknown) => user.client.put(pagesPath(connection.id)).send({ pageIds });

      const tooMany = await put(['lim-1', 'lim-2', 'lim-3', 'lim-4', 'lim-5', 'lim-6']).expect(422);
      expect(tooMany.body).toMatchObject({ code: 'TOO_MANY_PAGES', meta: { max: 5 } });
      // Acima do teto do corpo (100) já é erro de validação do contrato.
      const flood = Array.from({ length: 101 }, (_, index) => `lim-${index + 1}`);
      expect((await put(flood).expect(422)).body.code).toBe('VALIDATION_ERROR');
      expect((await put(['lim-1', 'lim-1']).expect(422)).body.code).toBe('VALIDATION_ERROR');
      expect((await put('lim-1').expect(422)).body.code).toBe('VALIDATION_ERROR');
      expect((await user.client.put(pagesPath(connection.id)).send({}).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );

      const outside = await put(['lim-1', 'nao-e-da-conta']).expect(422);
      expect(outside.body.code).toBe('VALIDATION_ERROR');
      expect(outside.body.details).toEqual([
        { path: 'pageIds.1', message: 'Esta fanpage não está entre as que a conta administra' },
      ]);
      for (const pageId of ['sem-permissao', 'sem-token']) {
        const denied = await put([pageId]).expect(422);
        expect(denied.body.code).toBe('VALIDATION_ERROR');
        expect(denied.body.details[0]).toMatchObject({ path: 'pageIds.0' });
      }
      const options = facebookPagesResponseSchema.parse(
        (await user.client.get(pagesPath(connection.id)).expect(200)).body,
      );
      expect(
        options.items
          .filter((item) => !item.canPublish)
          .map((item) => item.externalId)
          .sort(),
      ).toEqual(['sem-permissao', 'sem-token']);
      expect(await ctx.prisma.profile.count({ where: { workspaceId: user.workspaceId } })).toBe(0);

      const five = await put(['lim-1', 'lim-2', 'lim-3', 'lim-4', 'lim-5']).expect(200);
      expect(five.body.profiles).toHaveLength(5);
    });

    it('RN-02: uma fanpage pertence a um único bloco da área', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const provider = ctx.providers.of('FACEBOOK');
      provider.pages = [fakePage('rn-1', { name: 'Loja' }), fakePage('rn-2', { name: 'Blog' })];
      const first = await connectFacebook(user, 'Bloco Um');
      const second = await connectFacebook(user, 'Bloco Dois');
      const chosen = await user.client
        .put(pagesPath(first.connection.id))
        .send({ pageIds: ['rn-1'] })
        .expect(200);
      const profileId = chosen.body.profiles[0].id as string;

      const seen = facebookPagesResponseSchema.parse(
        (await user.client.get(pagesPath(second.connection.id)).expect(200)).body,
      );
      expect(seen.items.find((item) => item.externalId === 'rn-1')).toMatchObject({
        selected: false,
        inOtherBlock: { id: first.block.id, name: 'Bloco Um' },
      });
      expect(seen.items.find((item) => item.externalId === 'rn-2')?.inOtherBlock).toBeNull();

      const conflict = await user.client
        .put(pagesPath(second.connection.id))
        .send({ pageIds: ['rn-2', 'rn-1'] })
        .expect(409);
      expect(conflict.body.code).toBe('PAGE_IN_ANOTHER_BLOCK');
      // `meta.pages` segue o formato do contrato.
      expect(pageConflictSchema.array().parse(conflict.body.meta.pages)).toEqual([
        { externalId: 'rn-1', name: 'Loja', block: { id: first.block.id, name: 'Bloco Um' } },
      ]);
      // Nada foi gravado pela metade.
      expect(await ctx.prisma.profile.count({ where: { socialAccountId: second.connection.id } })).toBe(0);

      // O primeiro bloco solta a fanpage; o segundo passa a poder escolhê-la — e é o MESMO perfil.
      await user.client.put(pagesPath(first.connection.id)).send({ pageIds: [] }).expect(200);
      const moved = await user.client
        .put(pagesPath(second.connection.id))
        .send({ pageIds: ['rn-1'] })
        .expect(200);
      expect(moved.body.profiles[0]).toMatchObject({
        id: profileId,
        blockId: second.block.id,
        blockName: 'Bloco Dois',
      });

      // Em outra área a mesma Página é livre.
      const other = await createLoggedUser(ctx, 'CLIENT');
      const foreign = await connectFacebook(other);
      await other.client
        .put(pagesPath(foreign.connection.id))
        .send({ pageIds: ['rn-1'] })
        .expect(200);
    });

    it('acesso da CONTA vencido: a conexão continua ACTIVE e as rotas de fanpages respondem CONNECTION_EXPIRED até reconectar', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const provider = ctx.providers.of('FACEBOOK');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        externalId: 'fb-conta-1',
        pages: 1,
        profile: { externalId: 'venc-1' },
      });
      const path = pagesPath(fixture.account.id);
      // Este teste exercita a ida à rede: a lista guardada é apagada antes de cada consulta que precisa dela.
      const outOfCache = (): Promise<void> => ctx.app.get(ConnectionsService).forgetPages(fixture.account.id);
      provider.pages = [fakePage('venc-1'), fakePage('venc-2')];
      await user.client.get(path).expect(200);
      await outOfCache();
      const accessExpired = async (): Promise<boolean> =>
        connectionSchema.parse(await connectionOf(user.client, fixture.block.id, 'FACEBOOK'))
          .accountAccessExpired;
      expect(await accessExpired()).toBe(false);

      // A rede recusa o token da conta ao listar.
      provider.failNext('listPages', new ProviderError('AUTH', 'Sessão do Facebook encerrada.'));
      expect((await user.client.get(path).expect(409)).body.code).toBe('CONNECTION_EXPIRED');
      const calls = provider.calls.listPages.length;
      // Daí em diante nem consulta a rede.
      expect((await user.client.get(path).expect(409)).body.code).toBe('CONNECTION_EXPIRED');
      expect(
        (
          await user.client
            .put(path)
            .send({ pageIds: ['venc-2'] })
            .expect(409)
        ).body.code,
      ).toBe('CONNECTION_EXPIRED');
      expect(provider.calls.listPages).toHaveLength(calls);
      const flagged = (await connectionOf(user.client, fixture.block.id, 'FACEBOOK')) as Connection;
      expect(flagged).toMatchObject({
        status: 'ACTIVE',
        statusReason: null,
        reconnectBy: null,
        accountAccessExpired: true,
      });
      // A conferência manual devolve a mesma conexão, ainda com o aviso.
      const checked = await user.client.post(`/connections/${fixture.account.id}/check`).send({}).expect(200);
      expect(connectionSchema.parse(checked.body)).toMatchObject({
        status: 'ACTIVE',
        accountAccessExpired: true,
      });
      expect(flagged.profiles[0]).toMatchObject({
        id: fixture.profile.id,
        status: 'ACTIVE',
        connected: true,
      });
      expect((await user.client.get('/profiles').expect(200)).body.items).toHaveLength(1);

      // Reconectar com a mesma conta resolve: as fanpages escolhidas recebem o token novo.
      provider.account = fakeAccount('FACEBOOK', { externalId: 'fb-conta-1' });
      provider.tokens = fakeTokens('FACEBOOK', { accessToken: 'at-facebook-renovado' });
      const fresh = fakePage('venc-1');
      provider.pages = [fresh, fakePage('venc-2')];
      const login = await startOAuth(user.client, `/connections/${fixture.account.id}/reconnect`);
      const back = await oauthReturn(
        ctx,
        'facebook',
        { state: login.state, code: 'codigo-1' },
        login.flowCookie,
      );
      expect(returnParams(back)).toMatchObject({ resultado: 'ok' });
      expect(await accessExpired()).toBe(false);
      const ok = facebookPagesResponseSchema.parse((await user.client.get(path).expect(200)).body);
      expect(ok.items.find((item) => item.externalId === 'venc-1')?.selected).toBe(true);
      expect(provider.calls.listPages.at(-1)).toBe('at-facebook-renovado');
      const page = await ctx.prisma.profile.findUniqueOrThrow({ where: { id: fixture.profile.id } });
      expect(ctx.cipher.decrypt(page.tokenEnc as string)).toBe(fresh.token?.value);

      // Prazo do token da conta já passado: antes de desistir, renova na hora e lista com o token novo.
      const expire = () =>
        ctx.prisma.socialAccount.update({
          where: { id: fixture.account.id },
          data: { accessTokenExpiresAt: new Date(Date.now() - 60_000) },
        });
      await expire();
      await outOfCache();
      provider.refreshResult = fakeTokens('FACEBOOK', { accessToken: 'at-facebook-na-hora' });
      await user.client.get(path).expect(200);
      expect(provider.calls.refresh).toHaveLength(1);
      expect(provider.calls.listPages.at(-1)).toBe('at-facebook-na-hora');
      const renewed = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: fixture.account.id } });
      expect(ctx.cipher.decrypt(renewed.accessTokenEnc)).toBe('at-facebook-na-hora');

      // Rede fora do ar na renovação: PROVIDER_ERROR, sem marcar nada.
      await expire();
      await outOfCache();
      provider.failNext('refresh', new ProviderError('TRANSIENT', 'Facebook fora do ar.'));
      const before = provider.calls.listPages.length;
      expect((await user.client.get(path).expect(502)).body.code).toBe('PROVIDER_ERROR');

      // A rede recusa renovar: o acesso da conta fica marcado como vencido, sem listar.
      provider.failNext('refresh', new ProviderError('AUTH', 'Sessão do Facebook encerrada.'));
      expect((await user.client.get(path).expect(409)).body.code).toBe('CONNECTION_EXPIRED');
      expect((await user.client.get(path).expect(409)).body.code).toBe('CONNECTION_EXPIRED');
      expect(provider.calls.listPages).toHaveLength(before);
      expect(provider.calls.refresh).toHaveLength(3);
      expect(await connectionOf(user.client, fixture.block.id, 'FACEBOOK')).toMatchObject({
        status: 'ACTIVE',
        statusReason: null,
        accountAccessExpired: true,
      });

      // Só o Facebook tem esse aviso: nas outras redes o campo é sempre false, mesmo com a conexão expirada.
      const tiktok = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        block: fixture.block,
        status: 'EXPIRED',
      });
      const other = connectionSchema.parse(await connectionOf(user.client, fixture.block.id, 'TIKTOK'));
      expect(other).toMatchObject({ id: tiktok.account.id, status: 'EXPIRED', accountAccessExpired: false });
    });

    it('falha passageira da rede vira PROVIDER_ERROR; conexão de outra rede não tem fanpages', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const facebook = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        pages: 0,
      });
      const instagram = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'INSTAGRAM' });
      ctx.providers.of('FACEBOOK').failNext(
        'listPages',
        new ProviderError('RATE_LIMIT', 'Limite de chamadas do Facebook atingido.', {
          retryAfterSeconds: 90,
        }),
      );
      const limited = await user.client.get(pagesPath(facebook.account.id)).expect(502);
      expect(limited.body).toMatchObject({
        code: 'PROVIDER_ERROR',
        message: 'Limite de chamadas do Facebook atingido.',
        retryAfterSeconds: 90,
      });
      await user.client.get(pagesPath(facebook.account.id)).expect(200);
      expect((await user.client.get(pagesPath(instagram.account.id)).expect(404)).body.code).toBe(
        'NOT_FOUND',
      );
      expect(
        (await user.client.put(pagesPath(instagram.account.id)).send({ pageIds: [] }).expect(404)).body.code,
      ).toBe('NOT_FOUND');
      expect((await user.client.get(pagesPath(UNKNOWN_ID)).expect(404)).body.code).toBe('NOT_FOUND');
    });

    // ── Cota da Graph: a lista não vai à rede a cada requisição ─────────────
    describe('cache curto da lista de fanpages', () => {
      const redis = () => ctx.app.get(RedisService).client;
      const cacheKeys = async (connectionId: string): Promise<string[]> =>
        (await redisKeys(ctx.config.env.REDIS_PREFIX, ctx.config.env.REDIS_URL)).filter(
          (key) => key.includes(':cache:') && key.endsWith(connectionId),
        );
      const listed = async (user: LoggedUser, connectionId: string) =>
        facebookPagesResponseSchema.parse((await user.client.get(pagesPath(connectionId)).expect(200)).body);

      it('os padrões são 60 s de cache e 10 idas à rede por minuto por conexão', () => {
        expect(CONNECTION_NETWORK_LIMITS).toMatchObject({
          pagesCacheSeconds: 60,
          pagesFetchLimit: 10,
          pagesFetchWindowSeconds: 60,
        });
      });

      it('repetir a listagem não chama a rede; o cache guarda só o que sai na resposta, nunca token de página', async () => {
        const user = await createLoggedUser(ctx, 'CLIENT');
        const provider = ctx.providers.of('FACEBOOK');
        const pages = [fakePage('cache-1', { name: 'Loja' }), fakePage('cache-2', { name: 'Blog' })];
        provider.pages = pages;
        const mine = await connectFacebook(user, 'Com Cache');
        const neighbor = await connectFacebook(user, 'Vizinho');
        const calls = provider.calls.listPages.length;

        const first = await listed(user, mine.connection.id);
        expect(first.items.map((item) => item.externalId).sort()).toEqual(['cache-1', 'cache-2']);
        expect(provider.calls.listPages).toHaveLength(calls + 1);

        // A rede mudou, mas dentro do prazo a resposta é a guardada — 30 requisições, nenhuma chamada.
        provider.pages = [...pages, fakePage('cache-3')];
        for (let i = 0; i < 30; i += 1) expect(await listed(user, mine.connection.id)).toEqual(first);
        expect(provider.calls.listPages).toHaveLength(calls + 1);

        const [key] = await cacheKeys(mine.connection.id);
        expect(key).toBeDefined();
        const raw = (await redis().get(key as string)) as string;
        expect(raw).not.toMatch(SECRET_PATTERN);
        for (const page of pages) expect(raw).not.toContain(page.token?.value as string);
        for (const entry of JSON.parse(raw) as Record<string, unknown>[]) {
          expect(Object.keys(entry).sort()).toEqual([
            'avatarUrl',
            'canPublish',
            'category',
            'externalId',
            'name',
          ]);
        }
        const ttl = await redis().ttl(key as string);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(60);

        // O que depende do banco continua ao vivo: o vizinho escolhe uma fanpage e a lista guardada já mostra.
        await user.client
          .put(pagesPath(neighbor.connection.id))
          .send({ pageIds: ['cache-2'] })
          .expect(200);
        const afterNeighbor = provider.calls.listPages.length;
        const seen = await listed(user, mine.connection.id);
        expect(seen.items.find((item) => item.externalId === 'cache-2')?.inOtherBlock).toEqual({
          id: neighbor.block.id,
          name: 'Vizinho',
        });
        expect(provider.calls.listPages).toHaveLength(afterNeighbor);

        // Gravar as fanpages DESTA conexão apaga a lista guardada: a próxima listagem volta à rede.
        await user.client
          .put(pagesPath(mine.connection.id))
          .send({ pageIds: ['cache-1'] })
          .expect(200);
        expect(await cacheKeys(mine.connection.id)).toEqual([]);
        const fresh = await listed(user, mine.connection.id);
        expect(fresh.items.map((item) => item.externalId).sort()).toEqual(['cache-1', 'cache-2', 'cache-3']);
        expect(fresh.items.find((item) => item.externalId === 'cache-1')?.selected).toBe(true);
        expect(provider.calls.listPages).toHaveLength(afterNeighbor + 2);
      });

      it('a lista guardada vence sozinha no prazo', async () => {
        const user = await createLoggedUser(ctx, 'CLIENT');
        const provider = ctx.providers.of('FACEBOOK');
        provider.pages = [fakePage('prazo-1')];
        const { connection } = await connectFacebook(user);
        const calls = provider.calls.listPages.length;
        CONNECTION_NETWORK_LIMITS.pagesCacheSeconds = 1;
        try {
          await listed(user, connection.id);
          await listed(user, connection.id);
          expect(provider.calls.listPages).toHaveLength(calls + 1);
          await new Promise((resolve) => setTimeout(resolve, 1_200));
          await listed(user, connection.id);
          expect(provider.calls.listPages).toHaveLength(calls + 2);
        } finally {
          CONNECTION_NETWORK_LIMITS.pagesCacheSeconds = 60;
        }
      });

      it('reconectar, desconectar e apagar o bloco apagam a lista guardada', async () => {
        const user = await createLoggedUser(ctx, 'CLIENT');
        const provider = ctx.providers.of('FACEBOOK');
        provider.pages = [fakePage('inv-1')];
        const first = await connectFacebook(user, 'Reconectado');
        const second = await connectFacebook(user, 'Apagado');
        const firstAccount = await ctx.prisma.socialAccount.findUniqueOrThrow({
          where: { id: first.connection.id },
        });

        // Reconectar: o login novo concedeu outra fanpage; a listagem seguinte já a mostra.
        await listed(user, first.connection.id);
        expect(await cacheKeys(first.connection.id)).toHaveLength(1);
        provider.account = fakeAccount('FACEBOOK', { externalId: firstAccount.externalId });
        provider.pages = [fakePage('inv-1'), fakePage('inv-2')];
        const login = await startOAuth(user.client, `/connections/${first.connection.id}/reconnect`);
        const back = await oauthReturn(
          ctx,
          'facebook',
          { state: login.state, code: 'codigo-inv' },
          login.flowCookie,
        );
        expect(returnParams(back)).toMatchObject({ resultado: 'ok' });
        expect(await cacheKeys(first.connection.id)).toEqual([]);
        expect((await listed(user, first.connection.id)).items).toHaveLength(2);

        // Desconectar.
        expect(await cacheKeys(first.connection.id)).toHaveLength(1);
        await user.client.delete(`/connections/${first.connection.id}`).expect(204);
        expect(await cacheKeys(first.connection.id)).toEqual([]);

        // Apagar o bloco.
        await listed(user, second.connection.id);
        expect(await cacheKeys(second.connection.id)).toHaveLength(1);
        await user.client.delete(`/blocks/${second.block.id}`).expect(204);
        expect(await cacheKeys(second.connection.id)).toEqual([]);
      });

      it('gravar (que precisa da rede) e listar fora do cache têm teto por conexão: além dele, RATE_LIMITED sem chamar a rede', async () => {
        const user = await createLoggedUser(ctx, 'CLIENT');
        const provider = ctx.providers.of('FACEBOOK');
        provider.pages = [fakePage('teto-1')];
        const { connection } = await connectFacebook(user);
        const other = await connectFacebook(user);
        const calls = provider.calls.listPages.length;
        CONNECTION_NETWORK_LIMITS.pagesFetchLimit = 3;
        try {
          const save = () => user.client.put(pagesPath(connection.id)).send({ pageIds: ['teto-1'] });
          for (let i = 0; i < 3; i += 1) await save().expect(200);
          expect(provider.calls.listPages).toHaveLength(calls + 3);

          const blocked = await save().expect(429);
          expect(blocked.body.code).toBe('RATE_LIMITED');
          expect(blocked.body.message).toMatch(/fanpages/);
          expect(blocked.body.retryAfterSeconds).toBeGreaterThan(0);
          expect(blocked.body.retryAfterSeconds).toBeLessThanOrEqual(60);
          // A gravação apagou a lista guardada: listar agora também precisaria da rede, e também espera.
          expect((await user.client.get(pagesPath(connection.id)).expect(429)).body.code).toBe(
            'RATE_LIMITED',
          );
          expect(provider.calls.listPages).toHaveLength(calls + 3);
          // Corpo inválido continua sendo recusado antes de tudo, e a outra conexão não é afetada.
          expect(
            (await user.client.put(pagesPath(connection.id)).send({ pageIds: 'x' }).expect(422)).body.code,
          ).toBe('VALIDATION_ERROR');
          await listed(user, other.connection.id);
          expect(provider.calls.listPages).toHaveLength(calls + 4);
        } finally {
          CONNECTION_NETWORK_LIMITS.pagesFetchLimit = 10;
        }
      });
    });
  });
});
