import { type Destination, DESTINATION_NETWORK, type Network } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MetricsCollectorService } from '../src/modules/metrics/metrics-collector.service.js';
import { MetricsTuning } from '../src/modules/metrics/metrics.tuning.js';
import { PublishingTuning } from '../src/modules/publishing/publishing.tuning.js';
import { PublishAdapters } from '../src/providers/provider.types.js';
import { PublishAdaptersRegistry } from '../src/providers/publish/publish-adapters.registry.js';
import {
  SIMULATION_PUBLISH_ADAPTER,
  SIMULATION_TEXT_MARKERS,
} from '../src/providers/publish/simulation.publish.js';
import {
  createConnection,
  createPublishingFixture,
  createPublishMedia,
  createTestApp,
  createUser,
  FAST_PUBLISHING_TUNING,
  inMinutes,
  type TestApp,
  waitForPublication,
  waitForTarget,
} from './helpers/index.js';

/**
 * Envio de ponta a ponta com o REGISTRO DE VERDADE em modo simulação (`PROVIDERS_SIMULATION=true`, como no ambiente
 * de desenvolvimento): agendador + filas + worker chamando os adaptadores de simulação — sem adaptador falso no
 * meio. Confere que o registro entrega ao worker o que ele pede (interface de provider.types.ts) e que o `pending`
 * e os marcadores de falha viram, na entrega, o que o usuário vê. Nada sai para a internet.
 */
describe('envio com os adaptadores de simulação (registro real + worker)', () => {
  let ctx: TestApp;
  let workspaceId: string;
  let userId: string;
  let mediaId: string;

  beforeAll(async () => {
    const tuning = Object.assign(new PublishingTuning(), FAST_PUBLISHING_TUNING);
    ctx = await createTestApp(
      { PROCESS_ROLE: 'all', DATABASE_POOL_MAX: '10', PROVIDERS_SIMULATION: 'true' },
      { configure: (builder) => builder.overrideProvider(PublishingTuning).useValue(tuning) },
    );
    const created = await createUser(ctx);
    workspaceId = created.workspaceId;
    userId = created.user.id;
    mediaId = (await createPublishMedia(ctx, { workspaceId, uploadedById: userId })).id;
  });

  afterAll(async () => {
    await ctx.close();
  });

  const connect = (network: Network) => createConnection(ctx, { workspaceId, network });

  /** Entrega que só vence depois de o teste ajustar o texto: evita o agendador pegá-la antes. */
  async function publishWithText(destination: Destination, body: string) {
    const connection = await connect(DESTINATION_NETWORK[destination]);
    const { publication, targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets: [{ profile: connection.profile, destination, dueAt: inMinutes(30) }],
    });
    await ctx.prisma.publicationText.updateMany({
      where: { publicationId: publication.id, destination },
      data: { body },
    });
    await ctx.prisma.publicationTarget.update({ where: { id: targets[0]!.id }, data: { dueAt: new Date() } });
    return { publication, target: targets[0]! };
  }

  it('o worker recebe o registro real, em modo simulação', () => {
    expect(ctx.app.get(PublishAdapters)).toBeInstanceOf(PublishAdaptersRegistry);
    expect(ctx.app.get(PublishAdapters).get('TIKTOK_VIDEO').network).toBe('TIKTOK');
  });

  it('publica nos cinco destinos passando pelo "pending"; o TikTok termina como rascunho (D15)', async () => {
    const [instagram, facebook, tiktok, youtube] = await Promise.all([
      connect('INSTAGRAM'),
      connect('FACEBOOK'),
      connect('TIKTOK'),
      connect('YOUTUBE'),
    ]);
    const { publication, targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets: [
        { profile: instagram.profile },
        { profile: facebook.profile },
        { profile: tiktok.profile },
        { profile: youtube.profile, destination: 'YOUTUBE_VIDEO' },
        { profile: youtube.profile, destination: 'YOUTUBE_SHORTS' },
      ],
    });

    const tiktokTarget = targets[2]!;
    const others = targets.filter((target) => target.id !== tiktokTarget.id);
    const [published, draft] = await Promise.all([
      Promise.all(others.map((target) => waitForTarget(ctx, target.id, 'PUBLISHED', 25_000))),
      waitForTarget(ctx, tiktokTarget.id, 'DRAFT_SENT', 25_000),
    ]);
    // Rascunho: terminou para a fila, sem post ainda (sem publishedAt e sem link), com o acompanhamento marcado.
    expect(draft.externalId).toMatch(/^sim-tt-rascunho-[0-9a-f]{12}-[0-9a-z]+$/);
    expect(draft).toMatchObject({ publishedAt: null, permalink: null, errorKind: null });
    expect(draft.finishedAt).toBeInstanceOf(Date);
    expect(draft.nextMetricsAt!.getTime()).toBeGreaterThan(draft.finishedAt!.getTime());
    for (const target of published) {
      expect(target.externalId).toMatch(/^sim-(ig|fb|yt)-[0-9a-f]{12}$/);
      expect(target.permalink).toContain('https://simulacao.octopus.invalid/');
      expect(target.permalink).toContain(target.externalId);
      expect(target.errorKind).toBeNull();
      expect(target.platformState).toMatchObject({ adapter: SIMULATION_PUBLISH_ADAPTER, step: 'published' });
    }
    expect(new Set(published.map((target) => target.externalId)).size).toBe(4);
    // O rascunho conta como publicado na situação e nos contadores da publicação.
    const finished = await waitForPublication(ctx, publication.id, 'PUBLISHED');
    expect(finished).toMatchObject({ targetsPublished: 5, targetsFailed: 0 });
    expect(
      await ctx.prisma.auditLog.count({
        where: { action: 'publication.target_draft_sent', entityId: tiktokTarget.id },
      }),
    ).toBe(1);
  }, 40_000);

  it('acompanhamento: o rascunho simulado vira post na consulta depois de 10 min e passa a coletar métricas', async () => {
    const tiktok = await connect('TIKTOK');
    const { publication, targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets: [{ profile: tiktok.profile }],
    });
    const draft = await waitForTarget(ctx, targets[0]!.id, 'DRAFT_SENT', 15_000);
    const collector = ctx.app.get(MetricsCollectorService);
    const metricsTuning = ctx.app.get(MetricsTuning);

    // Antes dos 10 min: continua rascunho e agenda a próxima consulta.
    expect(await collector.handle({ kind: 'target', id: draft.id })).toBe('draft');
    const still = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: draft.id } });
    expect(still.status).toBe('DRAFT_SENT');
    expect(still.nextMetricsAt).not.toBeNull();

    // "Passam" 11 minutos: o id do rascunho simulado carrega o instante do envio.
    const sentAt = (Date.now() - 11 * 60 * 1000).toString(36);
    const olderId = draft.externalId!.replace(/-[0-9a-z]+$/, `-${sentAt}`);
    await ctx.prisma.publicationTarget.update({ where: { id: draft.id }, data: { externalId: olderId } });

    expect(await collector.handle({ kind: 'target', id: draft.id })).toBe('promoted');
    const post = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: draft.id } });
    expect(post.status).toBe('PUBLISHED');
    expect(post.externalId).toMatch(/^sim-tt-[0-9a-f]{12}$/);
    expect(post.permalink).toBe(`https://simulacao.octopus.invalid/tiktok/video/${post.externalId}`);
    expect(post.publishedAt).toBeInstanceOf(Date);
    expect(post.finishedAt).toEqual(draft.finishedAt);
    expect(post.nextMetricsAt!.getTime()).toBeGreaterThan(post.publishedAt!.getTime());
    expect(
      await ctx.prisma.auditLog.count({
        where: { action: 'publication.target_published', entityId: draft.id },
      }),
    ).toBe(1);
    const updated = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(updated.firstPublishedAt).toEqual(post.publishedAt);

    // Daqui em diante é um post comum: a coleta grava os números.
    metricsTuning.now = () => new Date(Date.now() + 15 * 60 * 1000);
    try {
      expect(await collector.handle({ kind: 'target', id: draft.id })).toBe('collected');
    } finally {
      metricsTuning.now = () => new Date();
    }
    expect(await ctx.prisma.targetMetricDaily.count({ where: { targetId: draft.id } })).toBe(1);
  }, 30_000);

  it('conta do TikTok sem video.upload: falha pedindo reconexão e a conexão fica expirada', async () => {
    const tiktok = await createConnection(ctx, {
      workspaceId,
      network: 'TIKTOK',
      scopes: ['user.info.basic', 'video.publish', 'video.list'],
    });
    const { targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets: [{ profile: tiktok.profile }],
    });
    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED', 15_000);
    expect(failed).toMatchObject({
      errorKind: 'AUTH',
      errorCode: 'scope_missing',
      errorMessage: 'Reconecte a conta do TikTok para autorizar o envio de rascunhos.',
      platformState: null,
    });
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: tiktok.account.id } });
    expect(account).toMatchObject({
      status: 'EXPIRED',
      statusReason: 'Reconecte a conta do TikTok para autorizar o envio de rascunhos.',
    });
  }, 30_000);

  it('#simular-erro: a entrega falha de vez como erro de conteúdo, sem novas tentativas', async () => {
    const { target } = await publishWithText(
      'INSTAGRAM_REELS',
      `Promoção ${SIMULATION_TEXT_MARKERS.content}`,
    );
    const failed = await waitForTarget(ctx, target.id, 'FAILED', 15_000);
    expect(failed).toMatchObject({ errorKind: 'CONTENT', errorCode: 'simulated_content' });
    expect(failed.errorMessage).toContain('simulada');
    expect(failed.externalId).toBeNull();
  }, 30_000);

  it('#simular-instavel: falha temporária duas vezes e o worker conclui sozinho', async () => {
    const { target } = await publishWithText(
      'FACEBOOK_REELS',
      `Novidade ${SIMULATION_TEXT_MARKERS.transient}`,
    );
    const published = await waitForTarget(ctx, target.id, 'PUBLISHED', 25_000);
    expect(published.externalId).toMatch(/^sim-fb-/);
    // As duas falhas temporárias contaram como tentativas com erro antes de a entrega sair.
    expect(published.attempts).toBeGreaterThanOrEqual(2);
  }, 40_000);
});
