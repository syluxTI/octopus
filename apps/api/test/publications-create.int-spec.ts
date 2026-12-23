/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import {
  type CreatePublicationsResponse,
  createPublicationsResponseSchema,
  type Destination,
  type PublicationDetail,
} from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MediaAsset } from '../src/generated/prisma/client.js';
import {
  captureRealtime,
  type ConnectionFixture,
  createConnection,
  createLoggedUser,
  createPublicationVideo,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';

const text = (destination: Destination, extra: Record<string, unknown> = {}) => ({
  destination,
  title: destination.startsWith('YOUTUBE') ? `Título ${destination}` : null,
  body: `Legenda para ${destination} #octopus`,
  ...extra,
});

describe('POST /publications (criar em lote)', () => {
  let ctx: TestApp;
  let user: LoggedUser;
  let other: LoggedUser;
  let video: MediaAsset;
  let instagram: ConnectionFixture;
  let facebook: ConnectionFixture;
  let tiktok: ConnectionFixture;
  let youtube: ConnectionFixture;

  beforeAll(async () => {
    ctx = await createTestApp();
    user = await createLoggedUser(ctx, 'CLIENT', { name: 'Marina Publicadora' });
    other = await createLoggedUser(ctx, 'CLIENT');
    const { workspaceId } = user;
    video = await createPublicationVideo(ctx, {
      workspaceId,
      uploadedById: user.user.id,
      originalName: 'lancamento.mp4',
    });
    instagram = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
    facebook = await createConnection(ctx, {
      workspaceId,
      network: 'FACEBOOK',
      block: instagram.block,
      pages: 2,
    });
    tiktok = await createConnection(ctx, { workspaceId, network: 'TIKTOK', block: instagram.block });
    youtube = await createConnection(ctx, { workspaceId, network: 'YOUTUBE', block: instagram.block });
  });
  afterAll(async () => {
    await ctx.close();
  });

  const newVideo = (overrides: Partial<Parameters<typeof createPublicationVideo>[1]> = {}) =>
    createPublicationVideo(ctx, { workspaceId: user.workspaceId, uploadedById: user.user.id, ...overrides });
  const countAll = async () => ({
    publications: await ctx.prisma.publication.count(),
    texts: await ctx.prisma.publicationText.count(),
    targets: await ctx.prisma.publicationTarget.count(),
  });
  /** Envia um corpo inválido e confere que NADA foi gravado. */
  async function expectRejected(body: unknown, status: number, code: string, client = user.client) {
    const before = await countAll();
    const response = await client.post('/publications').send(body as object);
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    expect(response.body.code).toBe(code);
    expect(await countAll()).toEqual(before);
    return response.body as {
      message: string;
      meta?: Record<string, unknown>;
      details?: { path: string; message: string }[];
    };
  }
  const simpleBody = (overrides: Record<string, unknown> = {}) => ({
    items: [{ mediaAssetId: video.id, baseText: 'Texto-base', texts: [text('INSTAGRAM_REELS')] }],
    targets: [{ profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' }],
    mode: 'NOW',
    ...overrides,
  });

  it('publicar agora: uma entrega por alvo, vencida, com textos e opções guardados no lugar certo', async () => {
    const events = await captureRealtime(ctx);
    const startedAt = Date.now();
    const response = await user.client
      .post('/publications')
      .send({
        items: [
          {
            mediaAssetId: video.id,
            baseText: '  Lançamento da semana  ',
            texts: [
              text('INSTAGRAM_REELS', { options: { shareToFeed: true }, aiGenerated: true, edited: true }),
              text('FACEBOOK_REELS'),
              text('TIKTOK_VIDEO', { title: 'ignorado', options: { allowComment: true, desconhecida: 1 } }),
              text('YOUTUBE_SHORTS', { options: { privacyStatus: 'unlisted' } }),
              // Destino sem nenhum alvo: o texto não é guardado.
              text('YOUTUBE_VIDEO'),
            ],
          },
        ],
        targets: [
          {
            profileId: instagram.profile.id,
            destination: 'INSTAGRAM_REELS',
            options: { shareToFeed: false },
          },
          { profileId: facebook.profiles[0]!.id, destination: 'FACEBOOK_REELS' },
          { profileId: facebook.profiles[1]!.id, destination: 'FACEBOOK_REELS' },
          {
            profileId: tiktok.profile.id,
            destination: 'TIKTOK_VIDEO',
            options: { privacyLevel: 'SELF_ONLY' },
          },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
        ],
        mode: 'NOW',
      })
      .expect(201);

    const body = createPublicationsResponseSchema.parse(response.body);
    expect(body.publications).toHaveLength(1);
    const publication = body.publications[0] as PublicationDetail;
    expect(publication).toMatchObject({
      batchId: body.batchId,
      baseText: 'Lançamento da semana',
      mode: 'NOW',
      scheduledAt: null,
      status: 'PROCESSING',
      createdByName: 'Marina Publicadora',
      destinations: ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'FACEBOOK_REELS', 'YOUTUBE_SHORTS'],
      counts: { total: 5, queue: 5, published: 0, failed: 0, other: 0 },
      metrics: { views: null, likes: null, comments: null, shares: null, saves: null, updatedAt: null },
      media: {
        id: video.id,
        originalName: 'lancamento.mp4',
        contentUrl: `/api/v1/media/${video.id}/content`,
        thumbnailUrl: null,
        durationMs: 30_000,
        purgedAt: null,
      },
      // Decisão P2: desligados por padrão, e a API sempre informa.
      varyTextPerProfile: false,
      staggerMinutes: 0,
    });
    expect(publication.texts.map((entry) => entry.destination)).toEqual([
      'INSTAGRAM_REELS',
      'TIKTOK_VIDEO',
      'FACEBOOK_REELS',
      'YOUTUBE_SHORTS',
    ]);
    expect(publication.texts[0]).toMatchObject({
      aiGenerated: true,
      edited: true,
      options: { shareToFeed: true },
    });
    // Título só existe no YouTube; chave de opção desconhecida não é guardada (o TikTok não tem opções: D15).
    expect(publication.texts[1]).toMatchObject({ title: null, options: {} });
    expect(publication.texts[1]!.options).not.toHaveProperty('desconhecida');
    expect(publication.texts[3]).toMatchObject({
      title: 'Título YOUTUBE_SHORTS',
      options: { privacyStatus: 'unlisted' },
    });

    expect(publication.targets).toHaveLength(5);
    for (const target of publication.targets) {
      expect(target).toMatchObject({
        status: 'SCHEDULED',
        attempts: 0,
        errorKind: null,
        skippedReason: null,
        text: null,
      });
      expect(new Date(target.dueAt).getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
      expect(new Date(target.dueAt).getTime()).toBeLessThanOrEqual(Date.now());
    }
    const byDestination = (destination: Destination) =>
      publication.targets.filter((target) => target.destination === destination);
    // Opções EFETIVAS: as do destino com as do alvo por cima, com os padrões.
    expect(byDestination('INSTAGRAM_REELS')[0]!.options).toEqual({ shareToFeed: false });
    expect(byDestination('TIKTOK_VIDEO')[0]!.options).toEqual({});
    expect(byDestination('YOUTUBE_SHORTS')[0]!.options).toMatchObject({
      privacyStatus: 'unlisted',
      categoryId: '22',
    });
    expect(byDestination('FACEBOOK_REELS')).toHaveLength(2);
    expect(byDestination('INSTAGRAM_REELS')[0]!.profile).toMatchObject({
      id: instagram.profile.id,
      kind: 'INSTAGRAM_ACCOUNT',
      network: 'INSTAGRAM',
      name: instagram.profile.name,
      blockId: instagram.block.id,
    });

    // No banco: o alvo guarda SÓ as opções próprias; as do destino ficam no texto.
    const rows = await ctx.prisma.publicationTarget.findMany({ where: { publicationId: publication.id } });
    const row = (profileId: string) => rows.find((entry) => entry.profileId === profileId)!;
    expect(row(instagram.profile.id).options).toEqual({ shareToFeed: false });
    // Opções antigas do TikTok (privacidade) não são mais guardadas.
    expect(row(tiktok.profile.id).options).toEqual({});
    expect(row(youtube.profile.id).options).toEqual({});
    expect(row(tiktok.profile.id)).toMatchObject({
      network: 'TIKTOK',
      workspaceId: user.workspaceId,
      platformState: null,
    });
    const stored = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(stored).toMatchObject({
      workspaceId: user.workspaceId,
      createdById: user.user.id,
      status: 'PROCESSING',
      targetsTotal: 5,
      targetsPublished: 0,
      targetsFailed: 0,
    });

    // Tempo real e auditoria (sem os textos).
    await events.waitFor(
      (event) => event.type === 'publication.updated' && event.publicationId === publication.id,
    );
    events.stop();
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'publication.created', entityId: publication.id },
    });
    expect(audit).toMatchObject({
      userId: user.user.id,
      workspaceId: user.workspaceId,
      entity: 'publication',
    });
    expect(audit.meta).toMatchObject({
      batchId: body.batchId,
      mode: 'NOW',
      mediaAssetId: video.id,
      targets: 5,
      staggerMinutes: 0,
      varyTextPerProfile: false,
      variedTargets: 0,
    });
    expect(JSON.stringify(audit.meta)).not.toMatch(/Legenda|Lançamento/);
  });

  it('agendar um lote: uma publicação por vídeo, mesmo batchId, entregas com dueAt no horário escolhido', async () => {
    const second = await newVideo({ originalName: 'segundo.mp4' });
    const scheduledAt = new Date(Date.now() + 3 * 60 * 60 * 1000);
    scheduledAt.setMilliseconds(0);
    const response = await user.client
      .post('/publications')
      .send({
        items: [
          {
            mediaAssetId: video.id,
            baseText: 'Primeiro',
            texts: [text('INSTAGRAM_REELS'), text('FACEBOOK_REELS')],
          },
          {
            mediaAssetId: second.id,
            baseText: 'Segundo',
            texts: [text('FACEBOOK_REELS'), text('INSTAGRAM_REELS')],
          },
        ],
        targets: [
          { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
          { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS' },
        ],
        mode: 'SCHEDULED',
        // Horário de Brasília, com fuso, como a tela envia.
        scheduledAt: new Date(scheduledAt.getTime() - 3 * 3600_000).toISOString().replace('.000Z', '-03:00'),
      })
      .expect(201);

    const body = response.body as CreatePublicationsResponse;
    expect(body.publications.map((publication) => publication.baseText)).toEqual(['Primeiro', 'Segundo']);
    expect(body.publications.map((publication) => publication.media.id)).toEqual([video.id, second.id]);
    for (const publication of body.publications) {
      expect(publication).toMatchObject({
        batchId: body.batchId,
        mode: 'SCHEDULED',
        status: 'SCHEDULED',
        scheduledAt: scheduledAt.toISOString(),
        counts: { total: 2, queue: 2 },
      });
      expect(publication.targets.map((target) => [target.status, target.dueAt])).toEqual([
        ['SCHEDULED', scheduledAt.toISOString()],
        ['SCHEDULED', scheduledAt.toISOString()],
      ]);
    }
    const rows = await ctx.prisma.publication.findMany({ where: { batchId: body.batchId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === 'SCHEDULED' && row.targetsTotal === 2)).toBe(true);
    // O acompanhamento do lote devolve as publicações na ordem dos vídeos enviados.
    const batch = await user.client.get(`/publications/batches/${body.batchId}`).expect(200);
    expect(
      (batch.body as CreatePublicationsResponse).publications.map((publication) => publication.id),
    ).toEqual(body.publications.map((publication) => publication.id));
    // Modo NOW ignora um horário enviado por engano.
    const now = await user.client
      .post('/publications')
      .send(simpleBody({ scheduledAt: scheduledAt.toISOString() }))
      .expect(201);
    expect(now.body.publications[0]).toMatchObject({ mode: 'NOW', scheduledAt: null });
  });

  describe('validações (nada é gravado)', () => {
    it('NO_TARGETS sem perfis; agendamento sem horário, no passado ou com corpo inválido', async () => {
      await expectRejected(simpleBody({ targets: [] }), 422, 'NO_TARGETS');
      await expectRejected({ items: simpleBody().items, mode: 'NOW' }, 422, 'NO_TARGETS');

      const missing = await expectRejected(simpleBody({ mode: 'SCHEDULED' }), 422, 'VALIDATION_ERROR');
      expect(missing.details).toContainEqual({
        path: 'scheduledAt',
        message: 'Informe a data e a hora do agendamento',
      });

      const past = new Date(Date.now() - 60_000).toISOString();
      await expectRejected(simpleBody({ mode: 'SCHEDULED', scheduledAt: past }), 422, 'SCHEDULE_IN_PAST');

      await expectRejected(simpleBody({ items: [] }), 422, 'VALIDATION_ERROR');
      await expectRejected({ items: 'vídeo', targets: 'perfil', mode: 'JÁ' }, 422, 'VALIDATION_ERROR');
      const repeated = await expectRejected(
        simpleBody({ targets: [simpleBody().targets[0], simpleBody().targets[0]] }),
        422,
        'VALIDATION_ERROR',
      );
      expect(repeated.details).toContainEqual({ path: 'targets.1', message: 'Perfil repetido' });
    });

    it('vídeo inexistente ou de outra área = 404; fora de READY = MEDIA_NOT_READY; incompatível = MEDIA_INVALID', async () => {
      const foreign = await createPublicationVideo(ctx, {
        workspaceId: other.workspaceId,
        uploadedById: other.user.id,
      });
      for (const mediaAssetId of [UNKNOWN_ID, foreign.id]) {
        const body = simpleBody();
        await expectRejected({ ...body, items: [{ ...body.items[0], mediaAssetId }] }, 404, 'NOT_FOUND');
      }

      const processing = await newVideo({ status: 'PROCESSING', durationMs: null, originalName: 'cru.mp4' });
      // O lote é atômico: o primeiro vídeo está certo, o segundo não.
      const notReady = await expectRejected(
        simpleBody({
          items: [simpleBody().items[0], { ...simpleBody().items[0], mediaAssetId: processing.id }],
        }),
        409,
        'MEDIA_NOT_READY',
      );
      expect(notReady.message).toContain('cru.mp4');
      expect(notReady.meta).toEqual({ media: [{ mediaAssetId: processing.id, status: 'PROCESSING' }] });

      // 11 minutos: Instagram e Facebook aceitam (P8: acima de 90 s o Facebook publica como vídeo comum da
      // Página); o TikTok não.
      const long = await newVideo({ durationMs: 11 * 60_000, originalName: 'longo.mp4' });
      const invalid = await expectRejected(
        {
          items: [
            {
              mediaAssetId: long.id,
              baseText: 'Texto',
              texts: [text('INSTAGRAM_REELS'), text('FACEBOOK_REELS'), text('TIKTOK_VIDEO')],
            },
          ],
          targets: [
            { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS' },
            { profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO' },
          ],
          mode: 'NOW',
        },
        422,
        'MEDIA_INVALID',
      );
      expect(invalid.message).toContain('TikTok aceita vídeos de até');
      expect(invalid.message).toContain('longo.mp4');
      expect(invalid.meta).toMatchObject({
        media: [{ mediaAssetId: long.id, destination: 'TIKTOK_VIDEO' }],
      });
      expect((invalid.meta!['media'] as unknown[]).length).toBe(1);
    });

    it('TARGET_INVALID diz qual alvo e por quê', async () => {
      const { workspaceId } = user;
      const foreign = await createConnection(ctx, { workspaceId: other.workspaceId, network: 'INSTAGRAM' });
      const disabled = await createConnection(ctx, {
        workspaceId,
        network: 'INSTAGRAM',
        profile: { enabled: false },
      });
      const expired = await createConnection(ctx, {
        workspaceId,
        network: 'INSTAGRAM',
        status: 'EXPIRED',
        statusReason: 'O acesso ao Instagram expirou. Reconecte.',
      });
      const pageExpired = await createConnection(ctx, {
        workspaceId,
        network: 'FACEBOOK',
        profile: { status: 'EXPIRED' },
      });
      const disconnected = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
      await ctx.prisma.profile.update({
        where: { id: disconnected.profile.id },
        data: { socialAccountId: null, blockId: null, removedAt: new Date() },
      });

      const rejected = await expectRejected(
        {
          items: [
            {
              mediaAssetId: video.id,
              baseText: 'Texto',
              texts: [text('INSTAGRAM_REELS'), text('FACEBOOK_REELS')],
            },
          ],
          targets: [
            { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: foreign.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: UNKNOWN_ID, destination: 'INSTAGRAM_REELS' },
            { profileId: disabled.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: expired.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: pageExpired.profile.id, destination: 'FACEBOOK_REELS' },
            { profileId: disconnected.profile.id, destination: 'INSTAGRAM_REELS' },
            { profileId: instagram.profile.id, destination: 'FACEBOOK_REELS' },
          ],
          mode: 'NOW',
        },
        422,
        'TARGET_INVALID',
      );
      const targets = rejected.meta!['targets'] as {
        profileId: string;
        destination: string;
        reason: string;
        message: string;
      }[];
      expect(targets.map((target) => [target.profileId, target.destination, target.reason])).toEqual([
        [foreign.profile.id, 'INSTAGRAM_REELS', 'NOT_FOUND'],
        [UNKNOWN_ID, 'INSTAGRAM_REELS', 'NOT_FOUND'],
        [disabled.profile.id, 'INSTAGRAM_REELS', 'DISABLED'],
        [expired.profile.id, 'INSTAGRAM_REELS', 'CONNECTION_INACTIVE'],
        [pageExpired.profile.id, 'FACEBOOK_REELS', 'CONNECTION_INACTIVE'],
        [disconnected.profile.id, 'INSTAGRAM_REELS', 'DISCONNECTED'],
        [instagram.profile.id, 'FACEBOOK_REELS', 'DESTINATION_NOT_SUPPORTED'],
      ]);
      expect(targets[3]!.message).toBe('O acesso ao Instagram expirou. Reconecte.');
      // O nome de um perfil de outra área não vaza.
      expect(JSON.stringify(rejected)).not.toContain(foreign.profile.name);

      const single = await expectRejected(
        simpleBody({ targets: [{ profileId: disabled.profile.id, destination: 'INSTAGRAM_REELS' }] }),
        422,
        'TARGET_INVALID',
      );
      expect(single.message).toContain('está desligado');
    });

    it('TEXT_MISSING lista os destinos sem texto; TEXT_TOO_LONG traz destino e limite', async () => {
      const targets = [
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
        { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
      ];
      const item = (texts: unknown[]) => ({ mediaAssetId: video.id, baseText: 'Texto', texts });
      const all = [text('INSTAGRAM_REELS'), text('FACEBOOK_REELS'), text('YOUTUBE_SHORTS')];

      const missing = await expectRejected(
        { items: [item(all), item([text('INSTAGRAM_REELS')])], targets, mode: 'NOW' },
        422,
        'TEXT_MISSING',
      );
      expect(missing.meta).toEqual({
        destinations: ['FACEBOOK_REELS', 'YOUTUBE_SHORTS'],
        items: [{ index: 1, mediaAssetId: video.id, destinations: ['FACEBOOK_REELS', 'YOUTUBE_SHORTS'] }],
      });

      const withText = (replacement: Record<string, unknown>) => ({
        items: [
          item(all.map((entry) => (entry.destination === replacement['destination'] ? replacement : entry))),
        ],
        targets,
        mode: 'NOW',
      });
      const caption = await expectRejected(
        withText(text('INSTAGRAM_REELS', { body: 'a'.repeat(2201) })),
        422,
        'TEXT_TOO_LONG',
      );
      expect(caption.meta).toEqual({
        destination: 'INSTAGRAM_REELS',
        field: 'body',
        limit: 2200,
        unit: 'chars',
      });
      const title = await expectRejected(
        withText(text('YOUTUBE_SHORTS', { title: 't'.repeat(101) })),
        422,
        'TEXT_TOO_LONG',
      );
      expect(title.meta).toMatchObject({ destination: 'YOUTUBE_SHORTS', field: 'title', limit: 100 });
      // O YouTube conta bytes: 2501 letras acentuadas passam de 5000 bytes.
      const bytes = await expectRejected(
        withText(text('YOUTUBE_SHORTS', { body: 'é'.repeat(2501) })),
        422,
        'TEXT_TOO_LONG',
      );
      expect(bytes.meta).toMatchObject({
        destination: 'YOUTUBE_SHORTS',
        field: 'body',
        limit: 5000,
        unit: 'bytes',
      });
      // Acima do teto do próprio schema, a resposta continua sendo a do limite da rede.
      const huge = await expectRejected(
        withText(text('FACEBOOK_REELS', { body: 'b'.repeat(10_001) })),
        422,
        'TEXT_TOO_LONG',
      );
      expect(huge.meta).toMatchObject({ destination: 'FACEBOOK_REELS', limit: 2200 });

      const noTitle = await expectRejected(
        withText(text('YOUTUBE_SHORTS', { title: '  ' })),
        422,
        'VALIDATION_ERROR',
      );
      expect(noTitle.details).toEqual([
        { path: 'items.0.texts.2.title', message: 'Informe o título para YouTube Shorts' },
      ]);
      const hashtags = Array.from({ length: 31 }, (_, index) => `#tag${index}`).join(' ');
      const tooMany = await expectRejected(
        withText(text('INSTAGRAM_REELS', { body: hashtags })),
        422,
        'VALIDATION_ERROR',
      );
      expect(tooMany.details).toEqual([
        { path: 'items.0.texts.0.body', message: 'Instagram aceita até 30 hashtags' },
      ]);
    });
  });

  describe('YouTube + Shorts no mesmo canal (P1: um envio para cada)', () => {
    const youtubeBody = (mediaAssetId: string, targets: unknown[]) => ({
      items: [{ mediaAssetId, baseText: 'Texto', texts: [text('YOUTUBE_VIDEO'), text('YOUTUBE_SHORTS')] }],
      targets,
      mode: 'NOW',
    });

    it('vídeo curto: as DUAS entregas do canal são criadas para envio; nenhuma nasce SKIPPED', async () => {
      const second = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'YOUTUBE' });
      const response = await user.client
        .post('/publications')
        .send(
          youtubeBody(video.id, [
            { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO' },
            { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
            { profileId: second.profile.id, destination: 'YOUTUBE_VIDEO' },
          ]),
        )
        .expect(201);
      const publication = response.body.publications[0] as PublicationDetail;
      expect(publication.targets).toHaveLength(3);
      for (const target of publication.targets) {
        expect(target).toMatchObject({ status: 'SCHEDULED', skippedReason: null, finishedAt: null });
      }
      expect(
        publication.targets
          .filter((target) => target.profile.id === youtube.profile.id)
          .map((target) => target.destination),
      ).toEqual(['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS']);
      expect(publication).toMatchObject({
        status: 'PROCESSING',
        counts: { total: 3, queue: 3, published: 0, failed: 0, other: 0 },
        destinations: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      });
      expect(publication.texts.map((entry) => entry.destination)).toEqual([
        'YOUTUBE_VIDEO',
        'YOUTUBE_SHORTS',
      ]);
      const stored = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
      expect(stored).toMatchObject({ targetsTotal: 3, targetsPublished: 0, targetsFailed: 0 });
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'publication.created', entityId: publication.id },
      });
      expect(audit.meta).toMatchObject({ targets: 3 });
      expect(audit.meta).not.toHaveProperty('skipped');
    });

    it('vídeo longo: o vídeo comum é enviado; com Shorts junto, o vídeo é recusado para Shorts', async () => {
      const long = await newVideo({ durationMs: 200_000 });
      const response = await user.client
        .post('/publications')
        .send(youtubeBody(long.id, [{ profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO' }]))
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      expect(publication.targets).toHaveLength(1);
      expect(publication.targets[0]).toMatchObject({ status: 'SCHEDULED', skippedReason: null });
      // Só o texto do destino presente nos alvos foi guardado.
      expect(publication.texts.map((entry) => entry.destination)).toEqual(['YOUTUBE_VIDEO']);

      const rejected = await expectRejected(
        youtubeBody(long.id, [
          { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO' },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
        ]),
        422,
        'MEDIA_INVALID',
      );
      expect(rejected.meta!['media']).toEqual([
        {
          mediaAssetId: long.id,
          destination: 'YOUTUBE_SHORTS',
          reasons: ['YouTube Shorts aceita vídeos de até 3 minutos'],
        },
      ]);
    });
  });

  describe('intervalo entre perfis (P2: staggerMinutes)', () => {
    const MINUTE = 60_000;
    /** Instagram, 2 Páginas, TikTok e o canal do YouTube com vídeo e Shorts — nesta ordem no corpo. */
    const staggerBody = (extra: Record<string, unknown>) => ({
      items: [
        {
          mediaAssetId: video.id,
          baseText: 'Texto',
          texts: [
            text('INSTAGRAM_REELS'),
            text('FACEBOOK_REELS'),
            text('YOUTUBE_VIDEO'),
            text('YOUTUBE_SHORTS'),
          ],
        },
      ],
      targets: [
        { profileId: facebook.profiles[1]!.id, destination: 'FACEBOOK_REELS' },
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
        { profileId: facebook.profiles[0]!.id, destination: 'FACEBOOK_REELS' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO' },
      ],
      ...extra,
    });
    /** Posição esperada de cada alvo dentro da SUA rede, na ordem do corpo. */
    const expectedIndex = (profileId: string, destination: Destination): number => {
      if (profileId === facebook.profiles[0]!.id) return 1;
      if (destination === 'YOUTUBE_VIDEO') return 1;
      return 0;
    };

    it('publicar agora: o 1º perfil de cada rede sai na hora e os seguintes N minutos depois, por rede', async () => {
      const startedAt = Date.now();
      const response = await user.client
        .post('/publications')
        .send(staggerBody({ mode: 'NOW', staggerMinutes: 15 }))
        .expect(201);
      const publication = createPublicationsResponseSchema.parse(response.body).publications[0]!;
      // Há entrega com hora futura, mas "publicar agora" já está em andamento.
      expect(publication).toMatchObject({ status: 'PROCESSING', staggerMinutes: 15, mode: 'NOW' });
      expect(publication.counts).toMatchObject({ total: 5, queue: 5 });

      const rows = await ctx.prisma.publicationTarget.findMany({ where: { publicationId: publication.id } });
      const base = Math.min(...rows.map((row) => row.dueAt.getTime()));
      expect(base).toBeGreaterThanOrEqual(startedAt - 1000);
      expect(base).toBeLessThanOrEqual(Date.now());
      for (const row of rows) {
        const index = expectedIndex(row.profileId, row.destination);
        expect(row.staggerIndex, `${row.destination}`).toBe(index);
        expect(row.dueAt.getTime()).toBe(base + index * 15 * MINUTE);
        expect(row.status).toBe('SCHEDULED');
      }
      // A saída mostra a hora prevista de cada entrega.
      for (const target of publication.targets) {
        const index = expectedIndex(target.profile.id, target.destination);
        expect(new Date(target.dueAt).getTime()).toBe(base + index * 15 * MINUTE);
      }
      const stored = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
      expect(stored.staggerMinutes).toBe(15);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'publication.created', entityId: publication.id },
      });
      expect(audit.meta).toMatchObject({ staggerMinutes: 15, varyTextPerProfile: false, variedTargets: 0 });
    });

    it('agendada: o escalonamento parte do horário agendado; a publicação continua SCHEDULED', async () => {
      const scheduledAt = new Date(Date.now() + 3 * 3600_000);
      scheduledAt.setMilliseconds(0);
      const response = await user.client
        .post('/publications')
        .send(staggerBody({ mode: 'SCHEDULED', scheduledAt: scheduledAt.toISOString(), staggerMinutes: 7 }))
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      expect(publication).toMatchObject({
        status: 'SCHEDULED',
        staggerMinutes: 7,
        scheduledAt: scheduledAt.toISOString(),
      });
      for (const target of publication.targets) {
        const index = expectedIndex(target.profile.id, target.destination);
        expect(new Date(target.dueAt).getTime()).toBe(scheduledAt.getTime() + index * 7 * MINUTE);
      }
    });

    it('sem intervalo (padrão) todos saem juntos, mas a posição na rede fica gravada; valor fora da faixa é recusado', async () => {
      const response = await user.client
        .post('/publications')
        .send(staggerBody({ mode: 'NOW' }))
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      expect(publication.staggerMinutes).toBe(0);
      expect(new Set(publication.targets.map((target) => target.dueAt)).size).toBe(1);
      const rows = await ctx.prisma.publicationTarget.findMany({ where: { publicationId: publication.id } });
      expect(rows.map((row) => row.staggerIndex).sort()).toEqual([0, 0, 0, 1, 1]);

      await expectRejected(staggerBody({ mode: 'NOW', staggerMinutes: 121 }), 422, 'VALIDATION_ERROR');
      await expectRejected(staggerBody({ mode: 'NOW', staggerMinutes: -1 }), 422, 'VALIDATION_ERROR');
    });
  });

  describe('variação por perfil (P2) sem chave de IA', () => {
    const twoPages = (extra: Record<string, unknown> = {}) => ({
      items: [{ mediaAssetId: video.id, baseText: 'Texto', texts: [text('FACEBOOK_REELS')] }],
      targets: facebook.profiles.map((profile) => ({ profileId: profile.id, destination: 'FACEBOOK_REELS' })),
      mode: 'NOW',
      ...extra,
    });

    it('destino com 2 ou mais perfis: 409 PROVIDER_NOT_CONFIGURED e nada é criado', async () => {
      const rejected = await expectRejected(
        twoPages({ varyTextPerProfile: true }),
        409,
        'PROVIDER_NOT_CONFIGURED',
      );
      expect(rejected.message).toContain('variação');
    });

    it('cada destino com um só perfil: não há o que variar, cria com o texto do destino', async () => {
      const response = await user.client
        .post('/publications')
        .send(simpleBody({ varyTextPerProfile: true }))
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      expect(publication.varyTextPerProfile).toBe(true);
      expect(publication.targets.map((target) => target.text)).toEqual([null]);
    });
  });

  it('vídeo com o arquivo removido (purgedAt): 409 MEDIA_NOT_READY e nada é criado', async () => {
    const purged = await newVideo({ originalName: 'antigo.mp4' });
    await ctx.prisma.mediaAsset.update({ where: { id: purged.id }, data: { purgedAt: new Date() } });
    const rejected = await expectRejected(
      { ...simpleBody(), items: [{ ...simpleBody().items[0], mediaAssetId: purged.id }] },
      409,
      'MEDIA_NOT_READY',
    );
    expect(rejected.message).toContain('antigo.mp4');
    expect(rejected.message).toContain('removido');
    expect(rejected.meta!['media']).toEqual([{ mediaAssetId: purged.id, status: 'READY' }]);
  });

  it('TikTok (rascunho, D15): sem opções; privacidade antiga é ignorada e a criação não consulta a rede', async () => {
    const created = await user.client
      .post('/publications')
      .send({
        items: [
          {
            mediaAssetId: video.id,
            baseText: 'Texto',
            texts: [text('TIKTOK_VIDEO', { options: { privacyLevel: 'TODO_MUNDO' } })],
          },
        ],
        targets: [{ profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO' }],
        mode: 'NOW',
      })
      .expect(201);
    const publication = created.body.publications[0] as PublicationDetail;
    expect(publication.targets[0]).toMatchObject({
      status: 'SCHEDULED',
      destination: 'TIKTOK_VIDEO',
      options: {},
    });
    expect(publication.texts[0]).toMatchObject({ destination: 'TIKTOK_VIDEO', options: {} });
  });

  it('isolamento: perfil e vídeo de outra área não servem; ADMIN cria na área indicada no cabeçalho', async () => {
    const mine = await createPublicationVideo(ctx, {
      workspaceId: other.workspaceId,
      uploadedById: other.user.id,
    });
    const rejected = await expectRejected(
      { ...simpleBody(), items: [{ ...simpleBody().items[0], mediaAssetId: mine.id }] },
      422,
      'TARGET_INVALID',
      other.client,
    );
    expect(rejected.meta!['targets']).toMatchObject([
      { profileId: instagram.profile.id, reason: 'NOT_FOUND' },
    ]);
    await expectRejected(simpleBody(), 404, 'NOT_FOUND', other.client);

    const admin = await createLoggedUser(ctx, 'ADMIN');
    // Na própria área o ADMIN não enxerga o vídeo do cliente; na área do cliente, sim.
    await expectRejected(simpleBody(), 404, 'NOT_FOUND', admin.client);
    const created = await admin.client
      .inWorkspace(user.workspaceId)
      .post('/publications')
      .send(simpleBody())
      .expect(201);
    const createdId = (created.body as CreatePublicationsResponse).publications[0]!.id;
    const stored = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: createdId } });
    expect(stored).toMatchObject({ workspaceId: user.workspaceId, createdById: admin.user.id });
    const targets = await ctx.prisma.publicationTarget.findMany({ where: { publicationId: stored.id } });
    expect(targets.every((target) => target.workspaceId === user.workspaceId)).toBe(true);
  });
});
