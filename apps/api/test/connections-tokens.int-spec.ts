/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { blockListResponseSchema, connectionSchema } from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../src/config/app-config.js';
import { AmqpService } from '../src/infra/amqp/amqp.service.js';
import { QUEUES } from '../src/infra/amqp/topology.js';
import { LockService } from '../src/infra/redis/lock.service.js';
import { ConnectionStateService } from '../src/modules/connections/connection-state.service.js';
import { CONNECTION_NETWORK_LIMITS } from '../src/modules/connections/connections.service.js';
import { ProfileCredentialsService } from '../src/modules/connections/profile-credentials.service.js';
import { refreshThresholdMs, TokenRefreshService } from '../src/modules/connections/token-refresh.service.js';
import { ProviderError } from '../src/providers/provider.types.js';
import { ConsumerRegistry } from '../src/worker/consumer-registry.js';
import { type ScheduledJob, SchedulerService } from '../src/worker/scheduler.service.js';
import {
  captureRealtime,
  type ConnectionFixture,
  type ConnectionsTestApp,
  createConnection,
  createConnectionsTestApp,
  createLoggedUser,
  createWorkspace,
  fakeAccount,
  fakeTokens,
  inDays,
  inMinutes,
} from './helpers/index.js';
import { inspectQueue, until } from './infra/support.js';

const SECRET_PATTERN = /accessToken|refreshToken|tokenEnc|TokenEnc|at-[a-z]+-\d|rt-[a-z]+-\d|token-da-pagina/;
const HOUR_MS = 3_600_000;
const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

async function providerError(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error('Esperava um ProviderError, mas a chamada deu certo');
}

describe('renovação de tokens, credenciais e conferência das conexões', () => {
  let ctx: ConnectionsTestApp;
  let refresher: TokenRefreshService;
  let credentials: ProfileCredentialsService;

  beforeAll(async () => {
    ctx = await createConnectionsTestApp();
    refresher = ctx.app.get(TokenRefreshService);
    credentials = ctx.app.get(ProfileCredentialsService);
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => ctx.providers.reset());

  const account = (fixture: ConnectionFixture) =>
    ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: fixture.account.id } });
  const profile = (id: string) => ctx.prisma.profile.findUniqueOrThrow({ where: { id } });
  const auditRows = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findMany({
      where: { action, entityId },
      orderBy: { id: 'asc' },
      select: { action: true, userId: true, workspaceId: true, meta: true },
    });
  /** Conta do YouTube cujo token de 1 hora vence em `minutes` (obtido há 60 - minutes). */
  const youtubeDue = async (workspaceId: string, minutes = 10): Promise<ConnectionFixture> =>
    createConnection(ctx, {
      workspaceId,
      network: 'YOUTUBE',
      accessTokenExpiresAt: inMinutes(minutes),
      lastRefreshedAt: minutesAgo(60 - minutes),
    });

  // ── Varredura ─────────────────────────────────────────────────────────────
  describe('varredura do agendador', () => {
    it('a antecedência é min(TOKEN_REFRESH_AHEAD_HOURS, metade da vida do token)', () => {
      const ahead = 24 * HOUR_MS;
      const issued = new Date('2026-12-02T12:00:00.000Z');
      const after = (ms: number): Date => new Date(issued.getTime() + ms);
      const base = { lastRefreshedAt: issued, createdAt: new Date('2026-01-01T00:00:00.000Z') };
      // YouTube (1 h) → 30 min; TikTok (2 h) → 1 h; Instagram (60 dias) → as 24 h configuradas.
      expect(refreshThresholdMs({ ...base, accessTokenExpiresAt: after(HOUR_MS) }, ahead)).toBe(HOUR_MS / 2);
      expect(refreshThresholdMs({ ...base, accessTokenExpiresAt: after(2 * HOUR_MS) }, ahead)).toBe(HOUR_MS);
      expect(refreshThresholdMs({ ...base, accessTokenExpiresAt: after(60 * 24 * HOUR_MS) }, ahead)).toBe(
        ahead,
      );
      expect(refreshThresholdMs({ ...base, accessTokenExpiresAt: null }, ahead)).toBe(0);
      // Sem lastRefreshedAt, a vida conta de createdAt.
      const created = { lastRefreshedAt: null, createdAt: issued };
      expect(refreshThresholdMs({ ...created, accessTokenExpiresAt: after(HOUR_MS) }, ahead)).toBe(
        HOUR_MS / 2,
      );
    });

    it('o job e o consumidor da fila tokens.renovar ficam registrados', () => {
      expect(ctx.app.get(SchedulerService).jobNames).toContain('tokens.refresh-scan');
      expect(ctx.app.get(ConsumerRegistry).registeredQueues).toContain(QUEUES.TOKENS_REFRESH);
      // O padrão do intervalo precisa caber na meia hora do YouTube.
      expect(ctx.config.env.TOKEN_REFRESH_SCAN_SECONDS).toBe(300);
    });

    it('o intervalo da varredura vem de TOKEN_REFRESH_SCAN_SECONDS', () => {
      const jobs: ScheduledJob[] = [];
      const queues: string[] = [];
      const service = new TokenRefreshService(
        ctx.prisma,
        new AppConfig({ ...ctx.config.env, TOKEN_REFRESH_SCAN_SECONDS: 45 }),
        ctx.providers,
        ctx.cipher,
        ctx.app.get(LockService),
        ctx.app.get(AmqpService),
        { registerJob: (job: ScheduledJob) => jobs.push(job) } as unknown as SchedulerService,
        { register: (queue: string) => queues.push(queue) } as unknown as ConsumerRegistry,
        ctx.app.get(ConnectionStateService),
      );
      service.onModuleInit();
      expect(jobs.map((job) => [job.name, job.intervalSeconds])).toEqual([['tokens.refresh-scan', 45]]);
      expect(queues).toEqual([QUEUES.TOKENS_REFRESH]);
    });

    it('publica só as contas ACTIVE que precisam de renovação e cada uma é tratada conforme a regra', async () => {
      // Contas de outros testes deste arquivo saem da varredura.
      await ctx.prisma.socialAccount.updateMany({ data: { status: 'ERROR' } });
      const { id: workspaceId } = await createWorkspace(ctx);
      const make = (options: Omit<Parameters<typeof createConnection>[1], 'workspaceId'>) =>
        createConnection(ctx, { workspaceId, ...options });

      const youtubeFresh = await make({ network: 'YOUTUBE' }); // 60 min de 60: longe da metade
      const youtubeNear = await youtubeDue(workspaceId, 20); // 20 min de 60: passou da metade
      const instagramFar = await make({
        network: 'INSTAGRAM',
        accessTokenExpiresAt: inDays(2),
        lastRefreshedAt: inDays(-58),
      });
      const instagramNear = await make({
        network: 'INSTAGRAM',
        accessTokenExpiresAt: inMinutes(12 * 60),
        lastRefreshedAt: inDays(-59),
      });
      const tiktokMid = await make({
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(90),
        lastRefreshedAt: minutesAgo(30),
      });
      const tiktokDeadline = await make({ network: 'TIKTOK', refreshTokenExpiresAt: minutesAgo(1) });
      const expired = await make({
        network: 'INSTAGRAM',
        accessTokenExpiresAt: inMinutes(60),
        lastRefreshedAt: inDays(-59),
        status: 'EXPIRED',
      });
      const noDeadline = await make({ network: 'INSTAGRAM', accessTokenExpiresAt: null });
      const facebookNear = await make({
        network: 'FACEBOOK',
        accessTokenExpiresAt: inMinutes(60),
        lastRefreshedAt: inDays(-59),
      });
      const facebookFlagged = await make({
        network: 'FACEBOOK',
        accessTokenExpiresAt: inMinutes(60),
        lastRefreshedAt: inDays(-59),
      });
      await ctx.prisma.socialAccount.update({
        where: { id: facebookFlagged.account.id },
        data: { meta: { accountAccessExpiredAt: new Date().toISOString() } },
      });

      const before = await inspectQueue(
        ctx.config.env.AMQP_PREFIX,
        QUEUES.TOKENS_REFRESH,
        ctx.config.env.AMQP_URL,
      );
      expect(await refresher.enqueueDue()).toBe(4); // youtubeNear, instagramNear, tiktokDeadline, facebookNear
      await until(
        async () =>
          (await inspectQueue(ctx.config.env.AMQP_PREFIX, QUEUES.TOKENS_REFRESH, ctx.config.env.AMQP_URL))
            .ready ===
          before.ready + 4,
        3_000,
        'quatro mensagens em tokens.renovar',
      );

      const outcome = async (fixture: ConnectionFixture): Promise<string> =>
        (await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome;
      expect(await outcome(youtubeFresh)).toBe('fresh');
      expect(await outcome(youtubeNear)).toBe('refreshed');
      expect(await outcome(instagramFar)).toBe('fresh');
      expect(await outcome(instagramNear)).toBe('refreshed');
      expect(await outcome(tiktokMid)).toBe('fresh');
      expect(await outcome(tiktokDeadline)).toBe('expired');
      expect(await outcome(expired)).toBe('skipped');
      expect(await outcome(noDeadline)).toBe('fresh');
      expect(await outcome(facebookNear)).toBe('refreshed');
      expect(await outcome(facebookFlagged)).toBe('skipped');
      expect(ctx.providers.of('YOUTUBE').calls.refresh).toHaveLength(1);
      expect(ctx.providers.of('INSTAGRAM').calls.refresh).toHaveLength(1);
      expect(ctx.providers.of('TIKTOK').calls.refresh).toHaveLength(0);
      expect(ctx.providers.of('FACEBOOK').calls.refresh).toHaveLength(1);
      // Depois de renovadas, a varredura seguinte não encontra mais nada.
      expect(await refresher.enqueueDue()).toBe(0);
    });
  });

  // ── Consumidor ────────────────────────────────────────────────────────────
  describe('renovação de uma conta', () => {
    it('token perto de vencer é renovado e gravado cifrado; mensagem repetida não chama a rede de novo', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await youtubeDue(workspaceId);
      const provider = ctx.providers.of('YOUTUBE');
      const expiresAt = inMinutes(60);
      provider.refreshResult = fakeTokens('YOUTUBE', {
        accessToken: 'at-youtube-renovado',
        refreshToken: fixture.tokens.refreshToken,
        accessTokenExpiresAt: expiresAt,
        scopes: ['youtube.upload'],
      });

      expect(await refresher.handleMessage({ socialAccountId: fixture.account.id })).toEqual({
        outcome: 'refreshed',
      });
      expect(provider.calls.refresh).toEqual([
        {
          accessToken: fixture.tokens.accessToken,
          refreshToken: fixture.tokens.refreshToken,
          // A validade guardada vai junto: é por ela que o Instagram aplica a regra das 24 h.
          accessTokenExpiresAt: expect.any(Date) as Date,
        },
      ]);
      const row = await account(fixture);
      expect(row.accessTokenEnc).toMatch(/^v1\./);
      expect(row.accessTokenEnc).not.toContain('at-youtube-renovado');
      expect(ctx.cipher.decrypt(row.accessTokenEnc)).toBe('at-youtube-renovado');
      expect(ctx.cipher.decrypt(row.refreshTokenEnc as string)).toBe(fixture.tokens.refreshToken);
      expect(row.accessTokenExpiresAt?.getTime()).toBe(expiresAt.getTime());
      expect(row.scopes).toEqual(['youtube.upload']);
      expect(row.status).toBe('ACTIVE');
      expect(row.lastRefreshedAt?.getTime()).toBeGreaterThan(Date.now() - 5_000);

      // Entrega "pelo menos uma vez": a segunda entrega relê a conta e não faz nada.
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe('fresh');
      expect(provider.calls.refresh).toHaveLength(1);
    });

    it('refresh token rotativo (TikTok) é gravado e é ele que vai na renovação seguinte', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(10),
        lastRefreshedAt: minutesAgo(110),
      });
      const provider = ctx.providers.of('TIKTOK');
      const reconnectBy = inDays(100);
      provider.refreshResult = fakeTokens('TIKTOK', {
        accessToken: 'at-tiktok-2',
        refreshToken: 'rt-tiktok-rotacionado',
        accessTokenExpiresAt: inMinutes(120),
        refreshTokenExpiresAt: reconnectBy,
      });
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'refreshed',
      );
      const row = await account(fixture);
      expect(ctx.cipher.decrypt(row.refreshTokenEnc as string)).toBe('rt-tiktok-rotacionado');
      expect(row.refreshTokenExpiresAt?.getTime()).toBe(reconnectBy.getTime());

      await ctx.prisma.socialAccount.update({
        where: { id: fixture.account.id },
        data: { accessTokenExpiresAt: inMinutes(5), lastRefreshedAt: minutesAgo(115) },
      });
      provider.refreshResult = null;
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'refreshed',
      );
      expect(provider.calls.refresh[1]).toMatchObject({
        accessToken: 'at-tiktok-2',
        refreshToken: 'rt-tiktok-rotacionado',
      });
      const rotated = await account(fixture);
      expect(ctx.cipher.decrypt(rotated.refreshTokenEnc as string)).not.toBe('rt-tiktok-rotacionado');
    });

    it('a rede não devolve refresh token nem prazo novos: os guardados continuam valendo', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const reconnectBy = inDays(90);
      const fixture = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(10),
        lastRefreshedAt: minutesAgo(110),
        refreshTokenExpiresAt: reconnectBy,
      });
      ctx.providers.of('TIKTOK').refreshResult = {
        accessToken: 'at-tiktok-so-acesso',
        refreshToken: null,
        accessTokenExpiresAt: inMinutes(120),
        refreshTokenExpiresAt: null,
        scopes: [],
      };
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'refreshed',
      );
      const row = await account(fixture);
      expect(ctx.cipher.decrypt(row.accessTokenEnc)).toBe('at-tiktok-so-acesso');
      expect(ctx.cipher.decrypt(row.refreshTokenEnc as string)).toBe(fixture.tokens.refreshToken);
      expect(row.refreshTokenExpiresAt?.getTime()).toBe(reconnectBy.getTime());
      expect(row.scopes).toEqual(fixture.account.scopes);
    });

    it('AUTH: conexão e perfis ficam EXPIRED com motivo legível, auditoria e aviso — sem tokens em lugar nenhum', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await youtubeDue(workspaceId);
      ctx.providers.of('YOUTUBE').failAlways(
        'refresh',
        new ProviderError('AUTH', `O Google revogou o acesso (token ${fixture.tokens.refreshToken ?? ''}).`, {
          code: 'invalid_grant',
        }),
      );
      const realtime = await captureRealtime(ctx);

      const result = await refresher.handleMessage({ socialAccountId: fixture.account.id });
      expect(result.outcome).toBe('expired');
      const row = await account(fixture);
      expect(row.status).toBe('EXPIRED');
      expect(row.statusReason).toBe('O Google revogou o acesso (token [omitido]).');
      expect(await profile(fixture.profile.id)).toMatchObject({
        status: 'EXPIRED',
        statusReason: row.statusReason,
        socialAccountId: fixture.account.id,
      });
      // Os tokens antigos continuam guardados (cifrados): só o novo login os substitui.
      expect(row.accessTokenEnc).toBe(fixture.account.accessTokenEnc);

      const event = await realtime.waitFor((item) => item.type === 'connection.updated');
      realtime.stop();
      expect(event).toMatchObject({ workspaceId, blockId: fixture.block.id, network: 'YOUTUBE' });
      const audit = await auditRows('connection.expired', fixture.account.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ userId: null, workspaceId });
      expect(audit[0]?.meta).toMatchObject({
        network: 'YOUTUBE',
        source: 'refresh',
        reason: row.statusReason,
      });
      expect(JSON.stringify(audit)).not.toMatch(SECRET_PATTERN);
      expect(JSON.stringify(realtime.events)).not.toMatch(SECRET_PATTERN);

      // Conta EXPIRED sai do ciclo: nova mensagem não chama a rede nem duplica auditoria.
      const calls = ctx.providers.of('YOUTUBE').calls.refresh.length;
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'skipped',
      );
      expect(ctx.providers.of('YOUTUBE').calls.refresh).toHaveLength(calls);
      expect(await auditRows('connection.expired', fixture.account.id)).toHaveLength(1);
    });

    it.each([
      ['TRANSIENT', new ProviderError('TRANSIENT', 'Rede fora do ar')],
      ['RATE_LIMIT', new ProviderError('RATE_LIMIT', 'Limite atingido', { retryAfterSeconds: 60 })],
      ['UNKNOWN', new ProviderError('UNKNOWN', 'Resposta inesperada')],
      ['erro inesperado', new Error('socket hang up')],
    ])('%s: nada muda, o handler não lança e o próximo ciclo tenta de novo', async (_label, failure) => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await youtubeDue(workspaceId);
      const provider = ctx.providers.of('YOUTUBE');
      provider.failNext('refresh', failure);

      const result = await refresher.handleMessage({ socialAccountId: fixture.account.id });
      expect(result.outcome).toBe('deferred');
      const row = await account(fixture);
      expect(row).toMatchObject({
        status: 'ACTIVE',
        statusReason: null,
        accessTokenEnc: fixture.account.accessTokenEnc,
        refreshTokenEnc: fixture.account.refreshTokenEnc,
      });
      expect((await profile(fixture.profile.id)).status).toBe('ACTIVE');
      expect(await auditRows('connection.expired', fixture.account.id)).toEqual([]);
      // A falha passou: a tentativa seguinte renova.
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'refreshed',
      );
      expect(provider.calls.refresh).toHaveLength(2);
    });

    it('PERMISSION: a conexão fica ERROR com o motivo', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await youtubeDue(workspaceId);
      ctx.providers
        .of('YOUTUBE')
        .failNext(
          'refresh',
          new ProviderError('PERMISSION', 'O aplicativo perdeu a permissão de envio no YouTube.'),
        );
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe('error');
      expect(await account(fixture)).toMatchObject({
        status: 'ERROR',
        statusReason: 'O aplicativo perdeu a permissão de envio no YouTube.',
      });
      expect(await auditRows('connection.error', fixture.account.id)).toHaveLength(1);
    });

    it('duas renovações simultâneas da mesma conta chamam a rede uma vez só', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(3),
        lastRefreshedAt: minutesAgo(117),
      });
      const provider = ctx.providers.of('TIKTOK');
      provider.refreshDelayMs = 250;
      const message = { socialAccountId: fixture.account.id };

      const outcomes = await Promise.all([
        refresher.handleMessage(message),
        refresher.handleMessage(message),
        refresher.handleMessage(message),
      ]);
      expect(outcomes.map((item) => item.outcome).sort()).toEqual(['busy', 'busy', 'refreshed']);
      expect(provider.calls.refresh).toHaveLength(1);

      // Renovação automática e renovação "na hora" ao mesmo tempo: a segunda espera a trava e reaproveita.
      await ctx.prisma.socialAccount.update({
        where: { id: fixture.account.id },
        data: { accessTokenExpiresAt: inMinutes(2), lastRefreshedAt: minutesAgo(118) },
      });
      const [scheduled, onDemand] = await Promise.all([
        refresher.refreshScheduled(fixture.account.id),
        new Promise((resolve) => setTimeout(resolve, 40)).then(() =>
          refresher.ensureFresh(fixture.account.id),
        ),
      ]);
      expect(scheduled.outcome).toBe('refreshed');
      expect(onDemand.outcome).toBe('fresh');
      expect(provider.calls.refresh).toHaveLength(2);
    });

    it('prazo fixo de reconexão vencido: EXPIRED sem chamar a rede', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        refreshTokenExpiresAt: minutesAgo(5),
      });
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'expired',
      );
      expect(ctx.providers.of('TIKTOK').calls.refresh).toEqual([]);
      const row = await account(fixture);
      expect(row.status).toBe('EXPIRED');
      expect(row.statusReason).toBe('O prazo de acesso ao TikTok chegou ao fim. Reconecte a conta.');
      expect((await profile(fixture.profile.id)).status).toBe('EXPIRED');
    });

    it('Facebook: recusa ao renovar o token da CONTA não expira a conexão; só marca o acesso da conta', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        pages: 2,
        accessTokenExpiresAt: inMinutes(60),
        lastRefreshedAt: inDays(-59),
      });
      const provider = ctx.providers.of('FACEBOOK');
      provider.failAlways('refresh', new ProviderError('AUTH', 'A sessão do Facebook foi encerrada.'));

      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'expired',
      );
      const row = await account(fixture);
      expect(row).toMatchObject({ status: 'ACTIVE', statusReason: null });
      expect(row.meta).toMatchObject({ accountAccessReason: 'A sessão do Facebook foi encerrada.' });
      expect((row.meta as Record<string, unknown>)['accountAccessExpiredAt']).toEqual(expect.any(String));
      for (const page of fixture.profiles) expect((await profile(page.id)).status).toBe('ACTIVE');
      expect(await auditRows('connection.expired', fixture.account.id)).toEqual([]);

      // As fanpages seguem publicando; alterar a escolha exige reconectar.
      const creds = await credentials.getForProfile(fixture.profile.id);
      expect(creds.accessToken).toBe(fixture.tokens.pageTokens[0]);
      const pages = await user.client.get(`/connections/${fixture.account.id}/facebook-pages`).expect(409);
      expect(pages.body.code).toBe('CONNECTION_EXPIRED');
      // E a conta marcada sai do ciclo de renovação.
      expect((await refresher.handleMessage({ socialAccountId: fixture.account.id })).outcome).toBe(
        'skipped',
      );
      expect(provider.calls.refresh).toHaveLength(1);
    });

    it('conta que não existe mais: a mensagem é descartada sem erro', async () => {
      const result = await refresher.handleMessage({
        socialAccountId: '018f0000-0000-7000-8000-000000000000',
      });
      expect(result.outcome).toBe('skipped');
    });
  });

  // ── Credenciais para as ondas 3 e 4 ───────────────────────────────────────
  describe('ProfileCredentialsService', () => {
    it('entrega as credenciais decifradas; fanpage usa o token da Página', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const instagram = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
      const facebook = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', pages: 2 });

      expect(await credentials.getForProfile(instagram.profile.id)).toEqual({
        accessToken: instagram.tokens.accessToken,
        profileExternalId: instagram.profile.externalId,
        accountExternalId: instagram.account.externalId,
      });
      expect(await credentials.getForProfile(facebook.profiles[1]?.id as string)).toEqual({
        accessToken: facebook.tokens.pageTokens[1],
        profileExternalId: facebook.profiles[1]?.externalId,
        accountExternalId: facebook.account.externalId,
      });
      // Perfil desligado pelo usuário continua conectado (as métricas seguem sendo coletadas).
      await ctx.prisma.profile.update({ where: { id: instagram.profile.id }, data: { enabled: false } });
      expect((await credentials.getForProfile(instagram.profile.id)).accessToken).toBe(
        instagram.tokens.accessToken,
      );
      expect(ctx.providers.of('INSTAGRAM').calls.refresh).toEqual([]);
    });

    it('renova na hora quando o token vence em menos de 5 minutos; chamadas simultâneas renovam uma vez', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const provider = ctx.providers.of('YOUTUBE');
      const comfortable = await createConnection(ctx, {
        workspaceId,
        network: 'YOUTUBE',
        accessTokenExpiresAt: inMinutes(10),
      });
      expect((await credentials.getForProfile(comfortable.profile.id)).accessToken).toBe(
        comfortable.tokens.accessToken,
      );
      expect(provider.calls.refresh).toEqual([]);

      const nearly = await createConnection(ctx, {
        workspaceId,
        network: 'YOUTUBE',
        accessTokenExpiresAt: inMinutes(2),
      });
      provider.refreshDelayMs = 150;
      provider.refreshResult = fakeTokens('YOUTUBE', {
        accessToken: 'at-youtube-na-hora',
        refreshToken: nearly.tokens.refreshToken,
      });
      const results = await Promise.all([
        credentials.getForProfile(nearly.profile.id),
        credentials.getForProfile(nearly.profile.id),
        credentials.getForProfile(nearly.profile.id),
      ]);
      for (const result of results) {
        expect(result).toEqual({
          accessToken: 'at-youtube-na-hora',
          profileExternalId: nearly.profile.externalId,
          accountExternalId: nearly.account.externalId,
        });
      }
      expect(provider.calls.refresh).toEqual([
        {
          accessToken: nearly.tokens.accessToken,
          refreshToken: nearly.tokens.refreshToken,
          // A validade guardada vai junto: é por ela que o Instagram aplica a regra das 24 h.
          accessTokenExpiresAt: expect.any(Date) as Date,
        },
      ]);
      expect(ctx.cipher.decrypt((await account(nearly)).accessTokenEnc)).toBe('at-youtube-na-hora');

      // Token já vencido também é renovado antes de ser entregue.
      const past = await createConnection(ctx, {
        workspaceId,
        network: 'YOUTUBE',
        accessTokenExpiresAt: minutesAgo(30),
      });
      provider.refreshDelayMs = 0;
      provider.refreshResult = null;
      const renewed = await credentials.getForProfile(past.profile.id);
      expect(renewed.accessToken).not.toBe(past.tokens.accessToken);
    });

    it('perfil inexistente, desconectado ou com a conexão EXPIRED/ERROR: ProviderError AUTH com mensagem legível', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const missing = await providerError(credentials.getForProfile('018f0000-0000-7000-8000-000000000000'));
      expect(missing).toMatchObject({ kind: 'AUTH', message: 'Este perfil não existe mais.' });

      const disconnected = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
      });
      await user.client.delete(`/connections/${disconnected.account.id}`).expect(204);
      const gone = await providerError(credentials.getForProfile(disconnected.profile.id));
      expect(gone.kind).toBe('AUTH');
      expect(gone.message).toMatch(/está desconectado.*Instagram/);

      const expired = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        status: 'EXPIRED',
        statusReason: 'O acesso ao TikTok expirou ou foi revogado. Reconecte a conta.',
      });
      expect(await providerError(credentials.getForProfile(expired.profile.id))).toMatchObject({
        kind: 'AUTH',
        message: 'O acesso ao TikTok expirou ou foi revogado. Reconecte a conta.',
      });
      const broken = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'YOUTUBE',
        status: 'ERROR',
      });
      expect((await providerError(credentials.getForProfile(broken.profile.id))).kind).toBe('AUTH');

      // Fanpage expirada dentro de uma conexão ativa.
      const facebook = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        pages: 2,
      });
      await ctx.prisma.profile.update({
        where: { id: facebook.profiles[0]?.id as string },
        data: { status: 'EXPIRED', statusReason: 'A Página revogou o acesso.' },
      });
      expect(
        await providerError(credentials.getForProfile(facebook.profiles[0]?.id as string)),
      ).toMatchObject({
        kind: 'AUTH',
        message: 'A Página revogou o acesso.',
      });
      expect((await credentials.getForProfile(facebook.profiles[1]?.id as string)).accessToken).toBe(
        facebook.tokens.pageTokens[1],
      );
      expect(ctx.providers.of('TIKTOK').calls.refresh).toEqual([]);
    });

    it('renovação na hora recusada (AUTH) expira a conexão; falha passageira devolve TRANSIENT e nada muda', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const provider = ctx.providers.of('TIKTOK');
      const transient = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(1),
      });
      provider.failNext('refresh', new ProviderError('TRANSIENT', 'O TikTok não respondeu.'));
      expect(await providerError(credentials.getForProfile(transient.profile.id))).toMatchObject({
        kind: 'TRANSIENT',
        message: 'O TikTok não respondeu.',
      });
      expect((await account(transient)).status).toBe('ACTIVE');
      // Na tentativa seguinte a rede responde.
      expect((await credentials.getForProfile(transient.profile.id)).accessToken).not.toBe(
        transient.tokens.accessToken,
      );

      const revoked = await createConnection(ctx, {
        workspaceId,
        network: 'TIKTOK',
        accessTokenExpiresAt: inMinutes(1),
      });
      provider.failNext('refresh', new ProviderError('AUTH', 'O usuário removeu o aplicativo no TikTok.'));
      expect(await providerError(credentials.getForProfile(revoked.profile.id))).toMatchObject({
        kind: 'AUTH',
        message: 'O usuário removeu o aplicativo no TikTok.',
      });
      expect(await account(revoked)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'O usuário removeu o aplicativo no TikTok.',
      });
      expect((await profile(revoked.profile.id)).status).toBe('EXPIRED');
      expect((await auditRows('connection.expired', revoked.account.id))[0]?.meta).toMatchObject({
        source: 'credentials',
      });
    });

    it('reportAuthFailure (token da conta, sem refresh token): conexão e perfil EXPIRED, auditoria e aviso; idempotente', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
      const realtime = await captureRealtime(ctx);

      const reason = 'O Instagram recusou o acesso: a senha da conta foi alterada.';
      expect(await credentials.reportAuthFailure(fixture.profile.id, reason)).toBe('EXPIRED');
      expect(await account(fixture)).toMatchObject({ status: 'EXPIRED', statusReason: reason });
      expect(await profile(fixture.profile.id)).toMatchObject({ status: 'EXPIRED', statusReason: reason });
      const event = await realtime.waitFor((item) => item.type === 'connection.updated');
      expect(event).toMatchObject({ workspaceId, blockId: fixture.block.id, network: 'INSTAGRAM' });
      const audit = await auditRows('connection.expired', fixture.account.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]?.meta).toMatchObject({ reason, source: 'publish' });

      realtime.clear();
      expect(await credentials.reportAuthFailure(fixture.profile.id, reason)).toBe('EXPIRED');
      expect(await auditRows('connection.expired', fixture.account.id)).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(realtime.events).toEqual([]);
      realtime.stop();
      expect((await providerError(credentials.getForProfile(fixture.profile.id))).message).toBe(reason);
      expect(ctx.providers.of('INSTAGRAM').calls.refresh).toEqual([]);

      expect(await credentials.reportAuthFailure('018f0000-0000-7000-8000-000000000000', reason)).toBe(
        'IGNORED',
      );
    });

    it('reportAuthFailure (rede com refresh token): se a rede aceita renovar, a conexão segue ACTIVE; se recusa, EXPIRED', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const provider = ctx.providers.of('TIKTOK');
      const healthy = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
      expect(
        await credentials.reportAuthFailure(healthy.profile.id, 'O TikTok recusou o token de acesso.'),
      ).toBe('RENEWED');
      expect((await account(healthy)).status).toBe('ACTIVE');
      expect(provider.calls.refresh).toHaveLength(1);
      // As credenciais seguintes já são as novas.
      expect((await credentials.getForProfile(healthy.profile.id)).accessToken).not.toBe(
        healthy.tokens.accessToken,
      );

      const dead = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
      provider.failNext('refresh', new ProviderError('AUTH', 'Autorização revogada no TikTok.'));
      expect(
        await credentials.reportAuthFailure(dead.profile.id, 'O TikTok recusou o token de acesso.'),
      ).toBe('EXPIRED');
      expect(await account(dead)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'Autorização revogada no TikTok.',
      });

      // Sem conseguir conferir (falha passageira ao renovar), vale o que quem publicava relatou.
      const unknown = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
      provider.failNext('refresh', new ProviderError('TRANSIENT', 'Rede fora do ar'));
      expect(
        await credentials.reportAuthFailure(unknown.profile.id, 'O TikTok recusou o token de acesso.'),
      ).toBe('EXPIRED');
      expect(await account(unknown)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'O TikTok recusou o token de acesso.',
      });
    });

    it('reportAuthFailure (fanpage): só o perfil expira; com todas as fanpages expiradas, a conexão também', async () => {
      const { id: workspaceId } = await createWorkspace(ctx);
      const fixture = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', pages: 2 });
      const [first, second] = fixture.profiles as [
        ConnectionFixture['profile'],
        ConnectionFixture['profile'],
      ];

      expect(await credentials.reportAuthFailure(first.id, 'A Página removeu o acesso do aplicativo.')).toBe(
        'EXPIRED',
      );
      expect(await profile(first.id)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'A Página removeu o acesso do aplicativo.',
      });
      expect((await profile(second.id)).status).toBe('ACTIVE');
      expect((await account(fixture)).status).toBe('ACTIVE');
      expect(await auditRows('profile.expired', first.id)).toHaveLength(1);
      expect(ctx.providers.of('FACEBOOK').calls.refresh).toEqual([]);

      expect(await credentials.reportAuthFailure(second.id, 'A Página removeu o acesso do aplicativo.')).toBe(
        'EXPIRED',
      );
      expect(await account(fixture)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'O acesso às fanpages desta conta expirou ou foi revogado. Reconecte a conta.',
      });
      expect(await auditRows('connection.expired', fixture.account.id)).toHaveLength(1);
    });
  });

  // ── Conferir na rede ──────────────────────────────────────────────────────
  describe('POST /connections/:id/check', () => {
    // Estes casos conferem a MESMA conexão várias vezes seguidas para exercitar a ida à rede: sem intervalo mínimo
    // (1 ms). O intervalo em si é testado em "intervalo mínimo entre conferências", logo abaixo.
    const defaultInterval = CONNECTION_NETWORK_LIMITS.checkIntervalSeconds;
    beforeAll(() => {
      CONNECTION_NETWORK_LIMITS.checkIntervalSeconds = 0.001;
    });
    afterAll(() => {
      CONNECTION_NETWORK_LIMITS.checkIntervalSeconds = defaultInterval;
    });

    it('consulta a rede agora: atualiza os dados, marca a conferência e reativa uma conexão com erro', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
        externalId: 'ig-conferida',
        status: 'ERROR',
        statusReason: 'Falha anterior.',
      });
      await ctx.prisma.socialAccount.update({
        where: { id: fixture.account.id },
        data: { lastCheckedAt: null },
      });
      const provider = ctx.providers.of('INSTAGRAM');
      provider.account = fakeAccount('INSTAGRAM', {
        externalId: 'ig-conferida',
        displayName: 'Nome Atualizado',
        username: 'novo',
      });
      (provider.account.profiles[0] as { name: string; followerCount: number }).name = 'Perfil Atualizado';
      (provider.account.profiles[0] as { name: string; followerCount: number }).followerCount = 4321;

      const response = await user.client.post(`/connections/${fixture.account.id}/check`).expect(200);
      expect(JSON.stringify(response.body)).not.toMatch(SECRET_PATTERN);
      const connection = connectionSchema.parse(response.body);
      expect(connection).toMatchObject({
        id: fixture.account.id,
        status: 'ACTIVE',
        statusReason: null,
        displayName: 'Nome Atualizado',
        username: 'novo',
      });
      expect(connection.lastCheckedAt).not.toBeNull();
      expect(connection.profiles[0]).toMatchObject({
        id: fixture.profile.id,
        name: 'Perfil Atualizado',
        followerCount: 4321,
        status: 'ACTIVE',
      });
      expect(provider.calls.fetchAccount).toEqual([fixture.tokens.accessToken]);
      expect(await auditRows('connection.reactivated', fixture.account.id)).toHaveLength(1);
    });

    it('a rede recusa o acesso: responde 200 com a conexão EXPIRED; falha passageira: 502 e nada muda', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'INSTAGRAM' });
      const provider = ctx.providers.of('INSTAGRAM');
      const path = `/connections/${fixture.account.id}/check`;

      provider.failNext('fetchAccount', new ProviderError('TRANSIENT', 'O Instagram não respondeu a tempo.'));
      const unavailable = await user.client.post(path).expect(502);
      expect(unavailable.body).toMatchObject({
        code: 'PROVIDER_ERROR',
        message: 'O Instagram não respondeu a tempo.',
      });
      expect((await account(fixture)).status).toBe('ACTIVE');

      provider.failNext(
        'fetchAccount',
        new ProviderError('AUTH', 'O usuário removeu o acesso do aplicativo.'),
      );
      const expired = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(expired).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'O usuário removeu o acesso do aplicativo.',
      });
      expect(expired.profiles[0]).toMatchObject({ status: 'EXPIRED', connected: true });
      expect((await auditRows('connection.expired', fixture.account.id))[0]?.meta).toMatchObject({
        source: 'check',
      });
      const listed = blockListResponseSchema.parse((await user.client.get('/blocks').expect(200)).body);
      expect(listed.totals).toMatchObject({ profilesAvailable: 0, connectionsNeedingAttention: 1 });

      ctx.providers.disable('INSTAGRAM');
      expect((await user.client.post(path).expect(409)).body.code).toBe('PROVIDER_NOT_CONFIGURED');
    });

    it('token de acesso recusado mas renovável (TikTok): renova, repete a consulta e a conexão segue ACTIVE', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        externalId: 'tt-check',
      });
      const provider = ctx.providers.of('TIKTOK');
      provider.account = fakeAccount('TIKTOK', { externalId: 'tt-check' });
      provider.failNext('fetchAccount', new ProviderError('AUTH', 'access_token_invalid'));
      const response = await user.client.post(`/connections/${fixture.account.id}/check`).expect(200);
      expect(response.body.status).toBe('ACTIVE');
      expect(provider.calls.refresh).toHaveLength(1);
      expect(provider.calls.fetchAccount).toHaveLength(2);
      expect(provider.calls.fetchAccount[1]).not.toBe(fixture.tokens.accessToken);

      // Token perto de vencer é renovado antes da consulta; renovação recusada → EXPIRED.
      await ctx.prisma.socialAccount.update({
        where: { id: fixture.account.id },
        data: { accessTokenExpiresAt: inMinutes(1) },
      });
      provider.failNext('refresh', new ProviderError('AUTH', 'Autorização revogada no TikTok.'));
      const expired = await user.client.post(`/connections/${fixture.account.id}/check`).expect(200);
      expect(expired.body).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'Autorização revogada no TikTok.',
      });
    });

    it('TikTok sem video.upload (conectado antes do envio como rascunho): continua pedindo reconexão', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        externalId: 'tt-sem-upload',
        scopes: ['user.info.basic', 'user.info.stats', 'video.publish', 'video.list'],
      });
      const provider = ctx.providers.of('TIKTOK');
      provider.account = fakeAccount('TIKTOK', { externalId: 'tt-sem-upload' });
      const checked = connectionSchema.parse(
        (await user.client.post(`/connections/${fixture.account.id}/check`).expect(200)).body,
      );
      expect(checked).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'Reconecte a conta do TikTok para autorizar o envio de rascunhos.',
      });
      expect(checked.profiles[0]).toMatchObject({ status: 'EXPIRED' });
      expect((await auditRows('connection.expired', fixture.account.id))[0]?.meta).toMatchObject({
        source: 'check',
      });
    });

    it('Facebook: confere o token de cada fanpage — inválida fica EXPIRED; todas inválidas expiram a conexão', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        externalId: 'fb-check',
        pages: 2,
      });
      const provider = ctx.providers.of('FACEBOOK');
      provider.account = fakeAccount('FACEBOOK', { externalId: 'fb-check' });
      const path = `/connections/${fixture.account.id}/check`;
      const [firstToken, secondToken] = fixture.tokens.pageTokens as [string, string];

      const healthy = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(healthy.status).toBe('ACTIVE');
      expect(provider.calls.checkProfileToken.map((call) => call.token).sort()).toEqual(
        [firstToken, secondToken].sort(),
      );
      expect(provider.calls.checkProfileToken.map((call) => call.profileExternalId).sort()).toEqual(
        fixture.profiles.map((page) => page.externalId).sort(),
      );

      provider.invalidPageTokens.add(firstToken);
      const partial = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(partial.status).toBe('ACTIVE');
      expect(partial.profiles.find((page) => page.id === fixture.profiles[0]?.id)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'O acesso a esta Página foi revogado.',
      });
      expect(partial.profiles.find((page) => page.id === fixture.profiles[1]?.id)?.status).toBe('ACTIVE');

      provider.invalidPageTokens.add(secondToken);
      const dead = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(dead.status).toBe('EXPIRED');
      expect(dead.profiles.every((page) => page.status === 'EXPIRED')).toBe(true);
      expect(await auditRows('connection.expired', fixture.account.id)).toHaveLength(1);

      // A rede volta a aceitar os tokens: perfis e conexão voltam a ACTIVE.
      provider.invalidPageTokens.clear();
      const back = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(back.status).toBe('ACTIVE');
      expect(back.profiles.every((page) => page.status === 'ACTIVE')).toBe(true);

      // Token da CONTA recusado: a conexão continua ACTIVE (as fanpages é que publicam).
      provider.failNext('fetchAccount', new ProviderError('AUTH', 'Sessão do Facebook encerrada.'));
      const flagged = connectionSchema.parse((await user.client.post(path).expect(200)).body);
      expect(flagged.status).toBe('ACTIVE');
      const pages = await user.client.get(`/connections/${fixture.account.id}/facebook-pages`).expect(409);
      expect(pages.body.code).toBe('CONNECTION_EXPIRED');
    });
  });

  // ── Cota das redes: a conferência não vai à rede a cada requisição ─────────
  describe('intervalo mínimo entre conferências da mesma conexão', () => {
    const checkPath = (fixture: ConnectionFixture): string => `/connections/${fixture.account.id}/check`;

    it('o padrão é 30 segundos por conexão', () => {
      expect(CONNECTION_NETWORK_LIMITS.checkIntervalSeconds).toBe(30);
    });

    it('repetir dentro do intervalo devolve a situação gravada, no formato do contrato, sem chamar a rede', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const intruder = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'YOUTUBE',
        externalId: 'yt-cota',
      });
      const other = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'YOUTUBE',
        externalId: 'yt-cota-2',
      });
      const provider = ctx.providers.of('YOUTUBE');
      provider.account = fakeAccount('YOUTUBE', { externalId: 'yt-cota', displayName: 'Canal Um' });

      // Quem não é da área recebe 404 e não gasta a vaga da conexão.
      await intruder.client.post(checkPath(fixture)).expect(404);
      expect(provider.calls.fetchAccount).toHaveLength(0);

      const first = connectionSchema.parse((await user.client.post(checkPath(fixture)).expect(200)).body);
      expect(first).toMatchObject({ status: 'ACTIVE', displayName: 'Canal Um' });
      expect(first.lastCheckedAt).not.toBeNull();
      expect(provider.calls.fetchAccount).toHaveLength(1);

      // Um CLIENT em laço: 25 requisições, nenhuma unidade da cota do YouTube gasta.
      provider.account = fakeAccount('YOUTUBE', { externalId: 'yt-cota', displayName: 'Canal Dois' });
      for (let i = 0; i < 25; i += 1) {
        const response = await user.client.post(checkPath(fixture)).expect(200);
        expect(JSON.stringify(response.body)).not.toMatch(SECRET_PATTERN);
        expect(connectionSchema.parse(response.body)).toEqual(first);
      }
      expect(provider.calls.fetchAccount).toHaveLength(1);
      expect(provider.calls.refresh).toHaveLength(0);
      expect((await account(fixture)).lastCheckedAt?.toISOString()).toBe(first.lastCheckedAt);

      // O intervalo é por conexão: outra conexão da mesma área confere normalmente.
      provider.account = fakeAccount('YOUTUBE', { externalId: 'yt-cota-2' });
      await user.client.post(checkPath(other)).expect(200);
      expect(provider.calls.fetchAccount).toHaveLength(2);

      // Passado o intervalo, a rede volta a ser consultada.
      provider.account = fakeAccount('YOUTUBE', { externalId: 'yt-cota', displayName: 'Canal Dois' });
      CONNECTION_NETWORK_LIMITS.checkIntervalSeconds = 0.2;
      try {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const later = connectionSchema.parse((await user.client.post(checkPath(fixture)).expect(200)).body);
        expect(later.displayName).toBe('Canal Dois');
        expect(provider.calls.fetchAccount).toHaveLength(3);
      } finally {
        CONNECTION_NETWORK_LIMITS.checkIntervalSeconds = 30;
      }
    });

    it('a vaga é gasta também quando a rede falha: insistir não vira chamada', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'INSTAGRAM' });
      const provider = ctx.providers.of('INSTAGRAM');
      provider.failAlways('fetchAccount', new ProviderError('RATE_LIMIT', 'Limite de chamadas atingido.'));

      const before = (await account(fixture)).lastCheckedAt;
      expect((await user.client.post(checkPath(fixture)).expect(502)).body.code).toBe('PROVIDER_ERROR');
      for (let i = 0; i < 5; i += 1) {
        const stored = connectionSchema.parse((await user.client.post(checkPath(fixture)).expect(200)).body);
        expect(stored.status).toBe('ACTIVE');
      }
      expect(provider.calls.fetchAccount).toHaveLength(1);
      // A conferência que não aconteceu não é dada como feita.
      expect((await account(fixture)).lastCheckedAt).toEqual(before);
    });

    it('Facebook: a segunda conferência não repete as chamadas por fanpage', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        externalId: 'fb-cota',
        pages: 3,
      });
      const provider = ctx.providers.of('FACEBOOK');
      provider.account = fakeAccount('FACEBOOK', { externalId: 'fb-cota' });

      await user.client.post(checkPath(fixture)).expect(200);
      expect(provider.calls.fetchAccount).toHaveLength(1);
      expect(provider.calls.checkProfileToken).toHaveLength(3);
      for (let i = 0; i < 5; i += 1) await user.client.post(checkPath(fixture)).expect(200);
      expect(provider.calls.fetchAccount).toHaveLength(1);
      expect(provider.calls.checkProfileToken).toHaveLength(3);
    });
  });
});

describe('renovação automática com o worker ligado (PROCESS_ROLE=all)', () => {
  let ctx: ConnectionsTestApp;

  beforeAll(async () => {
    ctx = await createConnectionsTestApp({ PROCESS_ROLE: 'all' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('varredura → fila tokens.renovar → consumidor: o token é renovado sem ninguém pedir', async () => {
    const { id: workspaceId } = await createWorkspace(ctx);
    const provider = ctx.providers.of('YOUTUBE');
    provider.refreshResult = fakeTokens('YOUTUBE', {
      accessToken: 'at-youtube-automatico',
      refreshToken: 'rt-youtube-mesmo',
    });
    const fixture = await createConnection(ctx, {
      workspaceId,
      network: 'YOUTUBE',
      refreshToken: 'rt-youtube-mesmo',
      accessTokenExpiresAt: inMinutes(10),
      lastRefreshedAt: minutesAgo(50),
    });
    const dying = await createConnection(ctx, {
      workspaceId,
      network: 'TIKTOK',
      accessTokenExpiresAt: inMinutes(5),
      lastRefreshedAt: minutesAgo(115),
    });
    ctx.providers
      .of('TIKTOK')
      .failAlways('refresh', new ProviderError('AUTH', 'Autorização revogada no TikTok.'));
    const realtime = await captureRealtime(ctx);
    expect(ctx.app.get(ConsumerRegistry).activeQueues).toContain(QUEUES.TOKENS_REFRESH);

    expect(await ctx.app.get(TokenRefreshService).enqueueDue()).toBe(2);

    await until(
      async () => {
        const [renewed, expired] = await Promise.all([
          ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: fixture.account.id } }),
          ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: dying.account.id } }),
        ]);
        return (
          ctx.cipher.decrypt(renewed.accessTokenEnc) === 'at-youtube-automatico' &&
          expired.status === 'EXPIRED'
        );
      },
      10_000,
      'o consumidor renovar o token e expirar a conta recusada',
    );
    await realtime.waitFor((event) => event.type === 'connection.updated' && event.network === 'TIKTOK');
    realtime.stop();
    expect(provider.calls.refresh).toHaveLength(1);
    // Nada foi para a fila morta: falha de autenticação é desfecho normal, não erro do consumidor.
    const queue = await inspectQueue(
      ctx.config.env.AMQP_PREFIX,
      QUEUES.TOKENS_REFRESH,
      ctx.config.env.AMQP_URL,
    );
    expect(queue.dead).toBe(0);
  });
});
