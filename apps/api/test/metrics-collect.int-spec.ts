/**
 * COLETA DE MÉTRICAS (Onda 4) — agendador + consumidor de `metricas.coletar`, com o AppModule real, PostgreSQL,
 * Redis e RabbitMQ de verdade e as redes falsas (`FakeMetricsAdapters`). O relógio da coleta é do teste.
 */
import type { Network } from '@octopus/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CacheService } from '../src/infra/redis/cache.service.js';
import { DashboardService } from '../src/modules/dashboard/dashboard.service.js';
import { METRICS_DISPATCH_JOB_NAME } from '../src/modules/metrics/metrics-dispatcher.service.js';
import { profileHoldKey } from '../src/modules/metrics/metrics.keys.js';
import { MetricsTuning } from '../src/modules/metrics/metrics.tuning.js';
import { postNotFoundError } from '../src/providers/metrics/metrics-common.js';
import { ProviderError } from '../src/providers/provider.types.js';
import { SchedulerService } from '../src/worker/scheduler.service.js';
import { captureRealtime, createConnection, createGate, createUser } from './helpers/index.js';
import {
  createDraftTarget,
  createMetricsTestApp,
  createPublishedTarget,
  type MetricsTestApp,
  profileDays,
  targetDays,
} from './helpers/metrics.js';
import { sleep, until } from './infra/support.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 10/11/2026 ao meio-dia em Brasília. */
const START = new Date('2026-11-10T15:00:00.000Z');
const after = (base: Date, seconds: number): Date => new Date(base.getTime() + seconds * 1000);

let ctx: MetricsTestApp;
const defaults = new MetricsTuning();

beforeAll(async () => {
  ctx = await createMetricsTestApp();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(() => {
  ctx.adapters.reset();
  ctx.drafts.reset();
  ctx.oauth.reset();
  ctx.clock.set(START);
});

afterEach(() => {
  ctx.tuning.collectDays = null;
  ctx.tuning.minRecollectSeconds = 0;
  ctx.tuning.notifyWindowSeconds = 0.05;
});

/** Uma área com um usuário e um perfil conectado. */
async function scenario(network: Network = 'TIKTOK', connection: { status?: 'ACTIVE' | 'EXPIRED' } = {}) {
  const { user, workspaceId } = await createUser(ctx);
  const fixture = await createConnection(ctx, { workspaceId, network, ...connection });
  return { workspaceId, userId: user.id, connection: fixture, profile: fixture.profile };
}

/** Área + perfil + uma entrega publicada há `ageSeconds`, já vencida para a coleta. */
async function publishedScenario(network: Network = 'TIKTOK', ageSeconds = 10 * MINUTE) {
  const base = await scenario(network);
  const publishedAt = after(ctx.clock.now(), -ageSeconds);
  const target = await createPublishedTarget(ctx, {
    workspaceId: base.workspaceId,
    createdById: base.userId,
    profile: base.profile,
    publishedAt,
  });
  return { ...base, target, publishedAt };
}

const collect = (targetId: string) => ctx.collector.handle({ kind: 'target', id: targetId });
const measure = (profileId: string) => ctx.collector.handle({ kind: 'profile', id: profileId });
const reload = (targetId: string) =>
  ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: targetId } });

describe('coleta das entregas', () => {
  it('primeira medição: o ganho do dia é o próprio acumulado; a entrega recebe os números e o próximo horário', async () => {
    const { target, publishedAt, workspaceId, profile, connection } = await publishedScenario('TIKTOK');
    ctx.adapters.post(target.externalId, { views: 100, likes: 10, comments: 2, shares: 1 });

    await expect(collect(target.id)).resolves.toBe('collected');

    const rows = await targetDays(ctx, target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: '2026-11-10',
      workspaceId,
      profileId: profile.id,
      destination: 'TIKTOK_VIDEO',
      views: 100,
      viewsDelta: 100,
      likes: 10,
      likesDelta: 10,
      comments: 2,
      commentsDelta: 2,
      shares: 1,
      sharesDelta: 1,
      // O TikTok não fornece salvamentos: acumulado null, ganho 0.
      saves: null,
      savesDelta: 0,
      collectedAt: START,
    });

    const stored = await reload(target.id);
    expect(stored).toMatchObject({
      status: 'PUBLISHED',
      views: 100,
      likes: 10,
      comments: 2,
      shares: 1,
      saves: null,
      metricsAt: START,
      // Post com 10 minutos: a próxima coleta é quando ele completar 1 hora.
      nextMetricsAt: after(publishedAt, HOUR),
      errorMessage: null,
    });

    expect(ctx.adapters.postCallsFor(target.externalId)).toEqual([
      {
        network: 'TIKTOK',
        destination: 'TIKTOK_VIDEO',
        externalId: target.externalId,
        publishedAt,
        profileExternalId: profile.externalId,
        accessToken: connection.tokens.accessToken,
      },
    ]);
  });

  it('outra coleta no mesmo dia sobrescreve a linha; no dia seguinte o ganho é a diferença; dia sem coleta não quebra a soma', async () => {
    const { target } = await publishedScenario('INSTAGRAM');
    ctx.adapters.post(
      target.externalId,
      { views: 100, likes: 10, comments: 1, shares: 0, saves: 4 },
      { views: 150, likes: 12, comments: 1, shares: 2, saves: 4 },
      { views: 400, likes: 30, comments: 6, shares: 2, saves: 9 },
      { views: 450, likes: 31, comments: 6, shares: 3, saves: 9 },
    );

    await collect(target.id);
    ctx.clock.advance(HOUR);
    await collect(target.id);

    let rows = await targetDays(ctx, target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: '2026-11-10',
      views: 150,
      viewsDelta: 150,
      likes: 12,
      likesDelta: 12,
    });
    expect(rows[0]).toMatchObject({ shares: 2, sharesDelta: 2, saves: 4, savesDelta: 4 });

    ctx.clock.advance(DAY);
    await collect(target.id);
    // Dois dias sem coleta (12 e 13): o ganho deles aparece no dia 14.
    ctx.clock.advance(3 * DAY);
    await collect(target.id);

    rows = await targetDays(ctx, target.id);
    expect(rows.map((row) => row.day)).toEqual(['2026-11-10', '2026-11-11', '2026-11-14']);
    expect(rows[1]).toMatchObject({
      views: 400,
      viewsDelta: 250,
      likes: 30,
      likesDelta: 18,
      commentsDelta: 5,
    });
    expect(rows[1]).toMatchObject({ shares: 2, sharesDelta: 0, saves: 9, savesDelta: 5 });
    expect(rows[2]).toMatchObject({
      views: 450,
      viewsDelta: 50,
      likesDelta: 1,
      sharesDelta: 1,
      savesDelta: 0,
    });

    // A soma dos ganhos diários é o acumulado da entrega.
    const stored = await reload(target.id);
    expect(rows.reduce((total, row) => total + row.viewsDelta, 0)).toBe(stored.views);
    expect(rows.reduce((total, row) => total + row.likesDelta, 0)).toBe(stored.likes);
    expect(stored).toMatchObject({ views: 450, likes: 31, comments: 6, shares: 3, saves: 9 });
  });

  it('o dia da medição é o de Brasília, não o UTC', async () => {
    // 02h UTC do dia 11 ainda é 23h do dia 10 em Brasília.
    ctx.clock.set('2026-11-11T02:00:00.000Z');
    const { target } = await publishedScenario();

    await collect(target.id);
    ctx.clock.advance(2 * HOUR);
    await collect(target.id);

    expect((await targetDays(ctx, target.id)).map((row) => row.day)).toEqual(['2026-11-10', '2026-11-11']);
  });

  it('acumulado que cai: o ganho do dia fica negativo e a soma continua igual ao acumulado', async () => {
    const { target } = await publishedScenario();
    ctx.adapters.post(target.externalId, { views: 100, likes: 20 }, { views: 120, likes: 17 });

    await collect(target.id);
    ctx.clock.advance(DAY);
    await collect(target.id);

    const rows = await targetDays(ctx, target.id);
    expect(rows[1]).toMatchObject({ views: 120, viewsDelta: 20, likes: 17, likesDelta: -3 });
    expect(rows.reduce((total, row) => total + row.likesDelta, 0)).toBe(17);
  });

  it('métrica que a rede não mandou: acumulado null e ganho 0, sem apagar o último valor conhecido', async () => {
    const { target } = await publishedScenario();
    ctx.adapters.post(
      target.externalId,
      { views: 100, likes: 5 },
      { likes: 8 },
      { views: 130, comments: 4 },
      { views: 130, likes: 12, comments: 4 },
    );

    await collect(target.id);
    let rows = await targetDays(ctx, target.id);
    expect(rows[0]).toMatchObject({ views: 100, viewsDelta: 100, comments: null, commentsDelta: 0 });
    expect(await reload(target.id)).toMatchObject({ views: 100, likes: 5, comments: null, shares: null });

    // Mesmo dia, a rede não mandou as visualizações desta vez: a linha e a entrega conservam as de antes.
    ctx.clock.advance(HOUR);
    await collect(target.id);
    rows = await targetDays(ctx, target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ views: 100, viewsDelta: 100, likes: 8, likesDelta: 8 });

    // Dia seguinte sem curtidas: linha nova com curtidas null e ganho 0; a entrega mantém o último número.
    ctx.clock.advance(DAY);
    await collect(target.id);
    rows = await targetDays(ctx, target.id);
    expect(rows[1]).toMatchObject({ views: 130, viewsDelta: 30, likes: null, likesDelta: 0 });
    expect(rows[1]).toMatchObject({ comments: 4, commentsDelta: 4 });
    expect(await reload(target.id)).toMatchObject({ views: 130, likes: 8, comments: 4 });

    // Quando as curtidas voltam, o ganho é contra o que já tinha sido contado (8).
    ctx.clock.advance(DAY);
    await collect(target.id);
    rows = await targetDays(ctx, target.id);
    expect(rows[2]).toMatchObject({ likes: 12, likesDelta: 4, viewsDelta: 0, commentsDelta: 0 });
  });

  it('cadência por idade do post: 1 h no primeiro dia, 6 h até o 7º dia, diária depois, e null no fim do período', async () => {
    const { target, publishedAt } = await publishedScenario('YOUTUBE', 0);
    const collectAt = async (ageSeconds: number): Promise<Date | null> => {
      ctx.clock.set(after(publishedAt, ageSeconds));
      await expect(collect(target.id)).resolves.toBe('collected');
      return (await reload(target.id)).nextMetricsAt;
    };
    const at = (ageSeconds: number): Date => after(publishedAt, ageSeconds);

    expect(await collectAt(10 * MINUTE)).toEqual(at(HOUR));
    // A coleta atrasou 5 segundos: a seguinte continua no múltiplo de 1 h da publicação.
    expect(await collectAt(HOUR + 5)).toEqual(at(2 * HOUR));
    expect(await collectAt(2 * DAY + MINUTE)).toEqual(at(2 * DAY + 6 * HOUR));
    expect(await collectAt(10 * DAY + 2 * HOUR)).toEqual(at(11 * DAY));
    // METRICS_COLLECT_DAYS = 30: a coleta do 30º dia é a última.
    expect(ctx.config.env.METRICS_COLLECT_DAYS).toBe(30);
    expect(await collectAt(29 * DAY + HOUR)).toEqual(at(30 * DAY));
    expect(await collectAt(30 * DAY + 5)).toBeNull();

    // Fim do período: os números ficam, a entrega segue PUBLISHED e o agendador não a enxerga mais.
    expect(await reload(target.id)).toMatchObject({ status: 'PUBLISHED', metricsAt: at(30 * DAY + 5) });
    ctx.clock.advance(5 * DAY);
    const calls = ctx.adapters.postCallsFor(target.externalId).length;
    await ctx.dispatcher.dispatchDue();
    await sleep(300);
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(calls);
  });

  it('o período de coleta vem dos ajustes quando informado (collectDays)', async () => {
    ctx.tuning.collectDays = 2;
    const { target, publishedAt } = await publishedScenario('TIKTOK', DAY + HOUR);

    await collect(target.id);
    expect((await reload(target.id)).nextMetricsAt).toEqual(after(publishedAt, DAY + 6 * HOUR));

    ctx.clock.set(after(publishedAt, 2 * DAY + 1));
    await collect(target.id);
    expect((await reload(target.id)).nextMetricsAt).toBeNull();
  });

  it('post apagado na rede: para de coletar, sem mudar a situação da entrega', async () => {
    const { target } = await publishedScenario();
    ctx.adapters.post(target.externalId, { views: 80 }, postNotFoundError('TIKTOK', 404));

    await collect(target.id);
    ctx.clock.advance(HOUR);
    await expect(collect(target.id)).resolves.toBe('stopped');

    const stored = await reload(target.id);
    expect(stored).toMatchObject({
      status: 'PUBLISHED',
      nextMetricsAt: null,
      views: 80,
      errorMessage: null,
      errorKind: null,
    });
    // O que já foi medido continua lá.
    expect(await targetDays(ctx, target.id)).toHaveLength(1);
  });

  it('AUTH: avisa a conexão; se a rede aceita renovar o acesso, repete na hora com o token novo', async () => {
    const { target, connection } = await publishedScenario('YOUTUBE');
    ctx.adapters.post(
      target.externalId,
      new ProviderError('AUTH', 'O YouTube recusou o token de acesso desta conta.'),
      { views: 55 },
    );

    await expect(collect(target.id)).resolves.toBe('collected');

    expect(ctx.oauth.of('YOUTUBE').calls.refresh).toHaveLength(1);
    const calls = ctx.adapters.postCallsFor(target.externalId);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.accessToken).toBe(connection.tokens.accessToken);
    expect(calls[1]?.accessToken).not.toBe(connection.tokens.accessToken);
    expect(await reload(target.id)).toMatchObject({ status: 'PUBLISHED', views: 55 });
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({
      where: { id: connection.account.id },
    });
    expect(account.status).toBe('ACTIVE');
  });

  it('AUTH sem renovação: a conexão fica EXPIRED (reportAuthFailure), a entrega não muda e passa a ser pulada', async () => {
    const { target, connection, publishedAt } = await publishedScenario('YOUTUBE');
    const reason = 'O YouTube recusou o token de acesso desta conta.';
    ctx.adapters.postAlways(target.externalId, new ProviderError('AUTH', reason));
    ctx.oauth.of('YOUTUBE').failAlways('refresh', new ProviderError('AUTH', 'Acesso revogado pelo usuário.'));

    await expect(collect(target.id)).resolves.toBe('auth');

    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({
      where: { id: connection.account.id },
    });
    expect(account.status).toBe('EXPIRED');
    expect(await reload(target.id)).toMatchObject({
      status: 'PUBLISHED',
      errorMessage: null,
      errorKind: null,
      metricsAt: null,
      // Volta no próximo horário normal.
      nextMetricsAt: after(publishedAt, HOUR),
    });
    expect(await targetDays(ctx, target.id)).toHaveLength(0);
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(1);

    // Conexão expirada: pulada sem erro e sem chamar a rede, mantendo a cadência.
    ctx.clock.advance(HOUR);
    await expect(collect(target.id)).resolves.toBe('skipped');
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(1);
    expect(await reload(target.id)).toMatchObject({
      status: 'PUBLISHED',
      nextMetricsAt: after(publishedAt, 2 * HOUR),
    });
  });

  it('limite da rede: adia respeitando o prazo informado (ou o padrão)', async () => {
    const { target } = await publishedScenario();
    ctx.adapters.post(
      target.externalId,
      new ProviderError('RATE_LIMIT', 'Muitas requisições.', { retryAfterSeconds: 30 * MINUTE }),
      new ProviderError('RATE_LIMIT', 'Muitas requisições.'),
    );

    await expect(collect(target.id)).resolves.toBe('waiting');
    expect(await reload(target.id)).toMatchObject({
      status: 'PUBLISHED',
      nextMetricsAt: after(START, 30 * MINUTE),
      errorMessage: null,
    });

    await expect(collect(target.id)).resolves.toBe('waiting');
    expect((await reload(target.id)).nextMetricsAt).toEqual(after(START, defaults.rateLimitDefaultSeconds));
  });

  it('falha passageira: nova tentativa com espera crescente; o sucesso zera a contagem', async () => {
    const { target } = await publishedScenario();
    const offline = new ProviderError('TRANSIENT', 'A rede não respondeu.');
    ctx.adapters.post(target.externalId, offline, offline, offline, { views: 9 }, offline);
    const waits: number[] = [];
    const attempt = async (): Promise<string> => {
      const result = await collect(target.id);
      const next = (await reload(target.id)).nextMetricsAt;
      if (result === 'retry' && next) waits.push((next.getTime() - ctx.clock.now().getTime()) / 1000);
      return result;
    };

    await expect(attempt()).resolves.toBe('retry');
    await expect(attempt()).resolves.toBe('retry');
    await expect(attempt()).resolves.toBe('retry');
    await expect(attempt()).resolves.toBe('collected');
    await expect(attempt()).resolves.toBe('retry');

    expect(waits).toEqual([5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 5 * MINUTE]);
    expect(await reload(target.id)).toMatchObject({ status: 'PUBLISHED', views: 9, errorMessage: null });
  });

  it('erro definitivo que não é "post apagado" (permissão, rede não configurada): tenta de novo bem depois', async () => {
    const { target } = await publishedScenario();
    ctx.adapters.post(target.externalId, new ProviderError('PERMISSION', 'Falta a permissão de leitura.'));

    await expect(collect(target.id)).resolves.toBe('failed');
    expect(await reload(target.id)).toMatchObject({
      status: 'PUBLISHED',
      nextMetricsAt: after(START, defaults.errorRetrySeconds),
      errorMessage: null,
    });

    ctx.adapters.disable('TIKTOK');
    await expect(collect(target.id)).resolves.toBe('failed');
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(1);
  });

  it('a nova tentativa por erro não passa do fim do período de coleta', async () => {
    const { target, publishedAt } = await publishedScenario('TIKTOK', 30 * DAY - HOUR);
    ctx.adapters.post(target.externalId, new ProviderError('PERMISSION', 'Falta a permissão de leitura.'));

    await expect(collect(target.id)).resolves.toBe('failed');

    expect(publishedAt).toEqual(after(START, -(30 * DAY - HOUR)));
    expect((await reload(target.id)).nextMetricsAt).toBeNull();
  });

  it('perfil desconectado, conexão expirada ou área desativada: pula sem erro e sem chamar a rede', async () => {
    const expired = await scenario('INSTAGRAM', { status: 'EXPIRED' });
    const publishedAt = after(START, -10 * MINUTE);
    const ofExpired = await createPublishedTarget(ctx, {
      workspaceId: expired.workspaceId,
      createdById: expired.userId,
      profile: expired.profile,
      publishedAt,
    });
    await expect(collect(ofExpired.id)).resolves.toBe('skipped');
    expect(await reload(ofExpired.id)).toMatchObject({
      status: 'PUBLISHED',
      nextMetricsAt: after(publishedAt, HOUR),
      metricsAt: null,
    });

    const removed = await publishedScenario('TIKTOK');
    await ctx.prisma.profile.update({ where: { id: removed.profile.id }, data: { removedAt: new Date() } });
    await expect(collect(removed.target.id)).resolves.toBe('skipped');

    const inactive = await publishedScenario('TIKTOK');
    await ctx.prisma.workspace.update({ where: { id: inactive.workspaceId }, data: { active: false } });
    await expect(collect(inactive.target.id)).resolves.toBe('skipped');
    // Área desativada: o horário fica como estava, para a coleta voltar quando a área for reativada.
    expect((await reload(inactive.target.id)).nextMetricsAt).toEqual(inactive.publishedAt);
    await ctx.dispatcher.dispatchDue();
    await sleep(200);

    for (const target of [ofExpired, removed.target, inactive.target]) {
      expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(0);
      expect(await targetDays(ctx, target.id)).toHaveLength(0);
    }
  });

  it('mensagem que não tem o que medir: entrega inexistente, não publicada ou sem identificador do post', async () => {
    const base = await scenario();
    await expect(collect('00000000-0000-4000-8000-000000000000')).resolves.toBe('ignored');

    const failed = await createPublishedTarget(ctx, {
      workspaceId: base.workspaceId,
      createdById: base.userId,
      profile: base.profile,
      publishedAt: START,
    });
    await ctx.prisma.publicationTarget.update({ where: { id: failed.id }, data: { status: 'FAILED' } });
    await expect(collect(failed.id)).resolves.toBe('ignored');

    const withoutId = await createPublishedTarget(ctx, {
      workspaceId: base.workspaceId,
      createdById: base.userId,
      profile: base.profile,
      publishedAt: START,
      externalId: null,
    });
    await expect(collect(withoutId.id)).resolves.toBe('stopped');
    expect((await reload(withoutId.id)).nextMetricsAt).toBeNull();
    expect(
      ctx.adapters.postCalls.filter((call) => call.profileExternalId === base.profile.externalId),
    ).toHaveLength(0);
  });

  it('mensagem repetida logo depois de uma medição é ignorada (minRecollectSeconds)', async () => {
    ctx.tuning.minRecollectSeconds = 60;
    const { target } = await publishedScenario();

    await expect(collect(target.id)).resolves.toBe('collected');
    ctx.clock.advance(20);
    await expect(collect(target.id)).resolves.toBe('ignored');
    ctx.clock.advance(60);
    await expect(collect(target.id)).resolves.toBe('collected');

    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(2);
  });
});

describe('agendador da coleta', () => {
  it('o job fica registrado quando METRICS_ENABLED=true', () => {
    expect(ctx.app.get(SchedulerService).jobNames).toContain(METRICS_DISPATCH_JOB_NAME);
  });

  it('duas passadas simultâneas não enfileiram a mesma coleta duas vezes; a fila leva ao consumidor', async () => {
    // Um "agora" anterior a todos os outros testes deste arquivo: só as entregas daqui estão vencidas.
    ctx.clock.set('2025-06-10T15:00:00.000Z');
    const now = ctx.clock.now();
    const base = await scenario('TIKTOK');
    const other = await scenario('INSTAGRAM');
    const targets = await Promise.all(
      [base, base, other].map((owner) =>
        createPublishedTarget(ctx, {
          workspaceId: owner.workspaceId,
          createdById: owner.userId,
          profile: owner.profile,
          publishedAt: after(now, -10 * MINUTE),
          nextMetricsAt: after(now, -MINUTE),
        }),
      ),
    );
    // Ainda não venceu: fica de fora.
    const future = await createPublishedTarget(ctx, {
      workspaceId: base.workspaceId,
      createdById: base.userId,
      profile: base.profile,
      publishedAt: after(now, -10 * MINUTE),
      nextMetricsAt: after(now, MINUTE),
    });
    for (const [index, target] of targets.entries()) {
      ctx.adapters.postAlways(target.externalId, { views: 10 * (index + 1) });
    }
    ctx.adapters.followersAlways(base.profile.externalId, 700);

    const [first, second] = await Promise.all([ctx.dispatcher.dispatchDue(), ctx.dispatcher.dispatchDue()]);

    expect(first.targets + second.targets).toBe(3);
    await until(
      async () =>
        (await ctx.prisma.targetMetricDaily.count({
          where: { targetId: { in: targets.map((t) => t.id) } },
        })) === 3,
      5_000,
      'as três entregas medidas',
    );
    await until(async () => (await profileDays(ctx, base.profile.id)).length === 1, 5_000, 'o perfil medido');
    await sleep(300);

    for (const [index, target] of targets.entries()) {
      // Com minRecollectSeconds = 0, uma mensagem duplicada viraria uma segunda chamada à rede.
      expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(1);
      expect(await reload(target.id)).toMatchObject({
        views: 10 * (index + 1),
        metricsAt: now,
        nextMetricsAt: after(now, 50 * MINUTE),
      });
    }
    expect(ctx.adapters.profileCallsFor(base.profile.externalId)).toHaveLength(1);
    expect(ctx.adapters.postCallsFor(future.externalId)).toHaveLength(0);
    expect((await reload(future.id)).nextMetricsAt).toEqual(after(now, MINUTE));

    // Nada mais vencido: outra passada não enfileira entrega nenhuma.
    expect((await ctx.dispatcher.dispatchDue()).targets).toBe(0);
  });

  it('ao enfileirar, empurra o prazo da entrega; enquanto a coleta não termina, ela não entra na fila de novo', async () => {
    // Anterior também ao teste de cima: só a entrega daqui está vencida.
    ctx.clock.set('2025-05-10T15:00:00.000Z');
    const now = ctx.clock.now();
    const base = await scenario('TIKTOK');
    const target = await createPublishedTarget(ctx, {
      workspaceId: base.workspaceId,
      createdById: base.userId,
      profile: base.profile,
      publishedAt: after(now, -10 * MINUTE),
      nextMetricsAt: after(now, -MINUTE),
    });
    const gate = createGate();
    ctx.adapters.post(target.externalId, async () => {
      await gate.wait;
      return { views: 42 };
    });

    try {
      expect((await ctx.dispatcher.dispatchDue()).targets).toBe(1);
      await until(() => ctx.adapters.postCallsFor(target.externalId).length === 1, 5_000, 'a coleta começar');

      expect((await reload(target.id)).nextMetricsAt).toEqual(after(now, defaults.queueLeaseSeconds));
      expect((await ctx.dispatcher.dispatchDue()).targets).toBe(0);
    } finally {
      gate.open();
    }

    await until(async () => (await reload(target.id)).views === 42, 5_000, 'a coleta gravar');
    expect((await reload(target.id)).nextMetricsAt).toEqual(after(now, 50 * MINUTE));
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(1);
  });
});

describe('coleta dos perfis (seguidores)', () => {
  it('primeira medição: ganho 0; dia seguinte: a diferença; outra medição no dia sobrescreve', async () => {
    const { profile } = await scenario('INSTAGRAM');
    ctx.adapters.followers(profile.externalId, 1500, 1530, 1525, null, 1600);

    await expect(measure(profile.id)).resolves.toBe('collected');
    let rows = await profileDays(ctx, profile.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: '2026-11-10',
      workspaceId: profile.workspaceId,
      followers: 1500,
      followersDelta: 0,
      collectedAt: START,
    });
    expect((await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profile.id } })).followerCount).toBe(
      1500,
    );

    ctx.clock.advance(DAY);
    await measure(profile.id);
    ctx.clock.advance(6 * HOUR);
    await measure(profile.id);
    rows = await profileDays(ctx, profile.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ day: '2026-11-11', followers: 1525, followersDelta: 25 });
    expect((await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profile.id } })).followerCount).toBe(
      1525,
    );

    // A rede não informou o total: o dia fica medido, sem número e sem ganho; o perfil mantém o último total.
    ctx.clock.advance(DAY);
    await expect(measure(profile.id)).resolves.toBe('collected');
    // No dia seguinte o ganho é contra a última medição COM número.
    ctx.clock.advance(DAY);
    await measure(profile.id);
    rows = await profileDays(ctx, profile.id);
    expect(rows[2]).toMatchObject({ day: '2026-11-12', followers: null, followersDelta: 0 });
    expect(rows[3]).toMatchObject({ day: '2026-11-13', followers: 1600, followersDelta: 75 });
    expect((await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profile.id } })).followerCount).toBe(
      1600,
    );
  });

  it('o agendador mede o perfil recém-conectado, não repete enquanto a medição do dia está fresca e volta no dia seguinte', async () => {
    ctx.clock.set('2025-08-10T15:00:00.000Z');
    const { profile } = await scenario('YOUTUBE');
    const calls = (): number => ctx.adapters.profileCallsFor(profile.externalId).length;
    ctx.adapters.followersAlways(profile.externalId, 900);
    const pass = async (expectedCalls: number): Promise<void> => {
      await ctx.dispatcher.dispatchDue();
      await until(() => calls() === expectedCalls, 5_000, `${expectedCalls} medições do perfil`).catch(
        () => undefined,
      );
      await until(
        async () => {
          const rows = await profileDays(ctx, profile.id);
          return (
            rows.at(-1)?.collectedAt.getTime() === ctx.clock.now().getTime() || calls() !== expectedCalls
          );
        },
        5_000,
        'a medição gravar',
      ).catch(() => undefined);
      await sleep(150);
      expect(calls()).toBe(expectedCalls);
    };

    await pass(1);
    expect(await profileDays(ctx, profile.id)).toHaveLength(1);

    // Mesma tarde: a linha de hoje é recente.
    ctx.clock.advance(HOUR);
    await pass(1);

    // Mais de `profileRefreshSeconds` depois, ainda no mesmo dia de Brasília: mede de novo e sobrescreve a linha.
    ctx.clock.advance(6 * HOUR);
    await pass(2);
    expect(await profileDays(ctx, profile.id)).toHaveLength(1);

    // Virou o dia em Brasília: linha nova.
    ctx.clock.advance(5 * HOUR);
    await pass(3);
    expect((await profileDays(ctx, profile.id)).map((row) => row.day)).toEqual(['2025-08-10', '2025-08-11']);
  });

  it('perfil desconectado ou com a conexão expirada: pulado, e o agendador nem o enfileira', async () => {
    ctx.clock.set('2025-09-10T15:00:00.000Z');
    const expired = await scenario('TIKTOK', { status: 'EXPIRED' });
    const removed = await scenario('TIKTOK');
    await ctx.prisma.profile.update({ where: { id: removed.profile.id }, data: { removedAt: new Date() } });

    await expect(measure(expired.profile.id)).resolves.toBe('skipped');
    await expect(measure(removed.profile.id)).resolves.toBe('skipped');
    await expect(measure('00000000-0000-4000-8000-000000000000')).resolves.toBe('ignored');
    await ctx.dispatcher.dispatchDue();
    await sleep(300);

    expect(ctx.adapters.profileCallsFor(expired.profile.externalId)).toHaveLength(0);
    expect(ctx.adapters.profileCallsFor(removed.profile.externalId)).toHaveLength(0);
    expect(await profileDays(ctx, expired.profile.id)).toHaveLength(0);
  });

  it('falha da rede: nada é gravado e o perfil fica seguro pelo prazo, sem voltar à fila a cada passada', async () => {
    ctx.clock.set('2025-10-10T15:00:00.000Z');
    const { profile } = await scenario('TIKTOK');
    ctx.adapters.followers(
      profile.externalId,
      new ProviderError('RATE_LIMIT', 'Muitas requisições.', { retryAfterSeconds: 120 }),
    );

    await expect(measure(profile.id)).resolves.toBe('waiting');

    expect(await profileDays(ctx, profile.id)).toHaveLength(0);
    expect(await ctx.app.get(CacheService).getJson(profileHoldKey(profile.id))).not.toBeNull();
    await ctx.dispatcher.dispatchDue();
    await sleep(300);
    expect(ctx.adapters.profileCallsFor(profile.externalId)).toHaveLength(1);

    // Medição com sucesso libera o perfil.
    ctx.adapters.followers(profile.externalId, 321);
    await expect(measure(profile.id)).resolves.toBe('collected');
    expect(await ctx.app.get(CacheService).getJson(profileHoldKey(profile.id))).toBeNull();
  });

  it('AUTH na medição da fanpage: a fanpage fica EXPIRED (reportAuthFailure) e nada é gravado', async () => {
    const { profile } = await scenario('FACEBOOK');
    ctx.adapters.followers(
      profile.externalId,
      new ProviderError('AUTH', 'O Facebook recusou o token da Página.'),
    );

    await expect(measure(profile.id)).resolves.toBe('auth');

    expect((await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profile.id } })).status).toBe(
      'EXPIRED',
    );
    expect(await profileDays(ctx, profile.id)).toHaveLength(0);
    await expect(measure(profile.id)).resolves.toBe('skipped');
    expect(ctx.adapters.profileCallsFor(profile.externalId)).toHaveLength(1);
  });
});

describe('aviso de métricas novas', () => {
  it('junta as coletas de uma área em um único `metrics.updated`, separado por área', async () => {
    ctx.tuning.notifyWindowSeconds = 0.6;
    const first = await publishedScenario('TIKTOK');
    const sibling = await createPublishedTarget(ctx, {
      workspaceId: first.workspaceId,
      createdById: first.userId,
      profile: first.profile,
      publishedAt: first.publishedAt,
    });
    const second = await publishedScenario('INSTAGRAM');
    const realtime = await captureRealtime(ctx);
    const updatesOf = (workspaceId: string) =>
      realtime.events.filter(
        (event) => event.type === 'metrics.updated' && event.workspaceId === workspaceId,
      );

    try {
      await collect(first.target.id);
      await collect(sibling.id);
      await measure(first.profile.id);
      await collect(second.target.id);
      expect(updatesOf(first.workspaceId)).toHaveLength(0);

      await realtime.waitFor(
        (event) => event.type === 'metrics.updated' && event.workspaceId === first.workspaceId,
      );
      await realtime.waitFor(
        (event) => event.type === 'metrics.updated' && event.workspaceId === second.workspaceId,
      );
      await sleep(300);
      expect(updatesOf(first.workspaceId)).toHaveLength(1);
      expect(updatesOf(second.workspaceId)).toHaveLength(1);
      expect(updatesOf(first.workspaceId)[0]).toMatchObject({
        type: 'metrics.updated',
        workspaceId: first.workspaceId,
      });

      // Coleta depois da janela fechada: outro aviso.
      ctx.clock.advance(HOUR);
      await collect(first.target.id);
      await ctx.notifier.flushAll();
      await until(() => updatesOf(first.workspaceId).length === 2, 3_000, 'o segundo aviso');

      // Coleta que não grava nada não avisa ninguém.
      ctx.adapters.post(first.target.externalId, new ProviderError('TRANSIENT', 'A rede não respondeu.'));
      await collect(first.target.id);
      await ctx.notifier.flushAll();
      await sleep(200);
      expect(updatesOf(first.workspaceId)).toHaveLength(2);
    } finally {
      realtime.stop();
    }
  });

  it('derruba o cache do Dashboard da área antes de avisar a tela', async () => {
    const { target, workspaceId } = await publishedScenario('TIKTOK');
    const dashboard = ctx.app.get(DashboardService);
    const query = { from: '2026-11-01', to: '2026-11-30' };
    const realtime = await captureRealtime(ctx);

    try {
      expect((await dashboard.summary(query, workspaceId)).totals.views).toBe(0);
      ctx.adapters.post(target.externalId, { views: 777, likes: 7 });

      await collect(target.id);
      await realtime.waitFor(
        (event) => event.type === 'metrics.updated' && event.workspaceId === workspaceId,
      );

      const summary = await dashboard.summary(query, workspaceId);
      expect(summary.totals).toMatchObject({ views: 777, likes: 7, engagements: 7 });
      expect(summary.updatedAt).toBe(START.toISOString());
    } finally {
      realtime.stop();
    }
  });
});

describe('acompanhamento do rascunho do TikTok (DRAFT_SENT, D15)', () => {
  /** Área + perfil do TikTok + um rascunho entregue há `ageSeconds`, já vencido para o acompanhamento. */
  async function draftScenario(ageSeconds = 10 * MINUTE) {
    const base = await scenario('TIKTOK');
    const sentAt = after(ctx.clock.now(), -ageSeconds);
    const target = await createDraftTarget(ctx, {
      workspaceId: base.workspaceId,
      createdById: base.userId,
      profile: base.profile,
      sentAt,
    });
    return { ...base, target, sentAt };
  }

  it('o agendador enfileira o rascunho; ainda rascunho: sem números, próxima consulta pela cadência', async () => {
    const { target, sentAt } = await draftScenario(10 * MINUTE);
    await ctx.dispatcher.dispatchDue();
    await until(() => ctx.drafts.calls.includes(target.externalId));
    await until(
      async () => (await reload(target.id)).nextMetricsAt?.getTime() === after(sentAt, 20 * MINUTE).getTime(),
    );

    const row = await reload(target.id);
    expect(row).toMatchObject({ status: 'DRAFT_SENT', publishedAt: null, permalink: null, metricsAt: null });
    expect(await targetDays(ctx, target.id)).toEqual([]);
    expect(ctx.adapters.postCallsFor(target.externalId)).toHaveLength(0);

    // Depois da primeira hora: de hora em hora; depois do primeiro dia: a cada 6 h.
    ctx.clock.set(after(sentAt, 2 * HOUR + 5 * MINUTE));
    expect(await collect(target.id)).toBe('draft');
    expect((await reload(target.id)).nextMetricsAt).toEqual(after(sentAt, 3 * HOUR));
    ctx.clock.set(after(sentAt, DAY + 5 * MINUTE));
    expect(await collect(target.id)).toBe('draft');
    expect((await reload(target.id)).nextMetricsAt).toEqual(after(sentAt, DAY + 6 * HOUR));
  });

  it('virou post: PUBLISHED com id público, link e publishedAt de agora; depois coleta os números', async () => {
    const { target, workspaceId } = await draftScenario();
    const postId = '7412345678901234567';
    ctx.drafts.script(target.externalId, {
      status: 'published',
      externalId: postId,
      permalink: `https://www.tiktok.com/@conta/video/${postId}`,
    });
    const realtime = await captureRealtime(ctx);
    try {
      expect(await collect(target.id)).toBe('promoted');
      const row = await reload(target.id);
      expect(row).toMatchObject({
        status: 'PUBLISHED',
        externalId: postId,
        permalink: `https://www.tiktok.com/@conta/video/${postId}`,
        publishedAt: ctx.clock.now(),
        finishedAt: target.finishedAt,
        errorKind: null,
      });
      expect(row.nextMetricsAt).toEqual(after(ctx.clock.now(), 10 * MINUTE));
      const publication = await ctx.prisma.publication.findUniqueOrThrow({
        where: { id: target.publicationId },
      });
      expect(publication).toMatchObject({ status: 'PUBLISHED', targetsPublished: 1 });
      expect(publication.firstPublishedAt).toEqual(ctx.clock.now());
      expect(
        await ctx.prisma.auditLog.count({
          where: { workspaceId, action: 'publication.target_published', entityId: target.id },
        }),
      ).toBe(1);
      await until(() =>
        realtime.events.some(
          (event) => event.type === 'target.updated' && 'targetId' in event && event.targetId === target.id,
        ),
      );

      // Daqui em diante é um post comum.
      ctx.adapters.post(postId, { views: 90 });
      ctx.clock.advance(10 * MINUTE);
      expect(await collect(target.id)).toBe('collected');
      expect((await reload(target.id)).views).toBe(90);
    } finally {
      realtime.stop();
    }
  });

  it('FAILED depois do rascunho: continua DRAFT_SENT, com o motivo e sem acompanhar', async () => {
    const { target } = await draftScenario();
    ctx.drafts.script(target.externalId, {
      status: 'failed',
      code: 'publish_cancelled',
      message: 'A publicação foi cancelada no TikTok.',
    });
    expect(await collect(target.id)).toBe('stopped');
    const row = await reload(target.id);
    expect(row).toMatchObject({
      status: 'DRAFT_SENT',
      errorKind: null,
      errorCode: 'publish_cancelled',
      nextMetricsAt: null,
      publishedAt: null,
    });
    expect(row.errorMessage).toBe(
      'O TikTok informou que o rascunho não foi publicado: A publicação foi cancelada no TikTok.',
    );
    const publication = await ctx.prisma.publication.findUniqueOrThrow({
      where: { id: target.publicationId },
    });
    expect(publication).toMatchObject({ status: 'PUBLISHED', targetsPublished: 1, targetsFailed: 0 });
  });

  it('consulta recusada por permissão (escopo): para de acompanhar sem mexer na entrega nem na conexão', async () => {
    const { target, connection } = await draftScenario();
    ctx.drafts.script(
      target.externalId,
      new ProviderError('PERMISSION', 'Sem permissão', { code: 'scope_not_authorized' }),
    );
    expect(await collect(target.id)).toBe('stopped');
    expect(await reload(target.id)).toMatchObject({
      status: 'DRAFT_SENT',
      nextMetricsAt: null,
      errorCode: null,
    });
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({
      where: { id: connection.account.id },
    });
    expect(account.status).toBe('ACTIVE');
  });

  it('falha passageira: tenta de novo com espera; passado o período, para e fica rascunho', async () => {
    const { target, sentAt } = await draftScenario();
    ctx.drafts.script(target.externalId, new ProviderError('TRANSIENT', 'Fora do ar'));
    expect(await collect(target.id)).toBe('retry');
    const retryAt = (await reload(target.id)).nextMetricsAt!;
    expect(retryAt.getTime()).toBeGreaterThan(ctx.clock.now().getTime());

    ctx.drafts.script(target.externalId, { status: 'draft' });
    ctx.clock.set(after(sentAt, 31 * DAY));
    expect(await collect(target.id)).toBe('draft');
    expect(await reload(target.id)).toMatchObject({ status: 'DRAFT_SENT', nextMetricsAt: null });
  });
});
