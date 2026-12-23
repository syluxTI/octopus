/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import {
  type PublicationDetail,
  publicationBatchResponseSchema,
  publicationDetailSchema,
  type PublicationListResponse,
  publicationListResponseSchema,
} from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ConnectionFixture,
  createBlock,
  createConnection,
  createLoggedUser,
  createPublicationFixture,
  createPublicationVideo,
  createTestApp,
  type HttpVerbs,
  type LoggedUser,
  type PublicationFixture,
  type TestApp,
} from './helpers/index.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';
const BATCH_ID = '018f0000-0000-7000-8000-00000000ba7c';

describe('leitura de publicações (Biblioteca e acompanhamento)', () => {
  let ctx: TestApp;
  let ana: LoggedUser;
  let bruno: LoggedUser;
  let admin: LoggedUser;
  let instagram: ConnectionFixture;
  let facebook: ConnectionFixture;
  let tiktok: ConnectionFixture;
  let youtube: ConnectionFixture;
  let cake: PublicationFixture;
  let workout: PublicationFixture;
  let tip: PublicationFixture;
  let everything: PublicationFixture;
  let foreign: PublicationFixture;
  const collectedEarly = new Date('2026-11-09T13:00:00.000Z');
  const collectedLate = new Date('2026-11-09T18:30:00.000Z');

  beforeAll(async () => {
    ctx = await createTestApp();
    ana = await createLoggedUser(ctx, 'CLIENT', { name: 'Ana Leitora' });
    bruno = await createLoggedUser(ctx, 'CLIENT');
    admin = await createLoggedUser(ctx, 'ADMIN');
    const { workspaceId } = ana;
    const createdById = ana.user.id;

    const block = await createBlock(ctx, workspaceId, { name: 'Bloco Leitura' });
    instagram = await createConnection(ctx, {
      workspaceId,
      network: 'INSTAGRAM',
      block,
      profile: { name: 'Ana no Insta' },
    });
    facebook = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', block, pages: 2 });
    tiktok = await createConnection(ctx, { workspaceId, network: 'TIKTOK', block });
    youtube = await createConnection(ctx, { workspaceId, network: 'YOUTUBE', block });
    const instagram2 = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
    const tiktok2 = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });

    const cakeVideo = await createPublicationVideo(ctx, {
      workspaceId,
      uploadedById: createdById,
      originalName: 'receita-bolo.mp4',
      thumbnailKey: 'testes/miniatura.jpg',
    });
    const gymVideo = await createPublicationVideo(ctx, {
      workspaceId,
      uploadedById: createdById,
      originalName: 'treino.mp4',
    });

    // 09/11 às 09:00 de Brasília.
    cake = await createPublicationFixture(ctx, {
      workspaceId,
      createdById,
      mediaAssetId: cakeVideo.id,
      baseText: 'Bolo de cenoura com cobertura',
      createdAt: new Date('2026-11-09T12:00:00.000Z'),
      targets: [
        {
          profileId: instagram.profile.id,
          destination: 'INSTAGRAM_REELS',
          status: 'PUBLISHED',
          views: 10,
          likes: 2,
          metricsAt: collectedEarly,
        },
        {
          profileId: facebook.profile.id,
          destination: 'FACEBOOK_REELS',
          status: 'PUBLISHED',
          views: 5,
          comments: 1,
          metricsAt: collectedLate,
        },
      ],
    });
    // 09/11 às 23:30 de Brasília (já é dia 10 em UTC).
    workout = await createPublicationFixture(ctx, {
      workspaceId,
      createdById,
      mediaAssetId: gymVideo.id,
      baseText: 'Série de pernas',
      createdAt: new Date('2026-11-10T02:30:00.000Z'),
      targets: [
        {
          profileId: tiktok.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'FAILED',
          options: { privacyLevel: 'SELF_ONLY' },
        },
      ],
    });
    // 10/11 às 00:00 de Brasília.
    tip = await createPublicationFixture(ctx, {
      workspaceId,
      createdById,
      mediaAssetId: gymVideo.id,
      baseText: 'Dica rápida',
      batchId: BATCH_ID,
      scheduledAt: new Date('2027-01-15T15:00:00.000Z'),
      createdAt: new Date('2026-11-10T03:00:00.000Z'),
      targets: [{ profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' }],
    });
    everything = await createPublicationFixture(ctx, {
      workspaceId,
      createdById,
      mediaAssetId: cakeVideo.id,
      baseText: 'Todas as situações',
      batchId: BATCH_ID,
      createdAt: new Date('2026-11-11T15:00:00.000Z'),
      texts: [
        { destination: 'YOUTUBE_SHORTS', title: 'Short', options: { privacyStatus: 'private' } },
        { destination: 'INSTAGRAM_REELS' },
        { destination: 'YOUTUBE_VIDEO', title: 'Vídeo' },
        { destination: 'TIKTOK_VIDEO', options: { allowComment: true }, aiGenerated: true },
        { destination: 'FACEBOOK_REELS' },
      ],
      targets: [
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'PUBLISHED' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO', status: 'SKIPPED' },
        {
          profileId: tiktok.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'FAILED',
          errorKind: 'AUTH',
          errorMessage: 'Conexão expirada.',
          options: { privacyLevel: 'SELF_ONLY' },
          platformState: { publishId: 'segredo-interno' },
        },
        {
          profileId: tiktok2.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'CANCELED',
          options: { privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: false },
        },
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'SCHEDULED' },
        { profileId: instagram2.profile.id, destination: 'INSTAGRAM_REELS', status: 'QUEUED' },
        { profileId: facebook.profiles[0]!.id, destination: 'FACEBOOK_REELS', status: 'PUBLISHING' },
        { profileId: facebook.profiles[1]!.id, destination: 'FACEBOOK_REELS', status: 'WAITING_LIMIT' },
      ],
    });

    const brunoInstagram = await createConnection(ctx, {
      workspaceId: bruno.workspaceId,
      network: 'INSTAGRAM',
    });
    foreign = await createPublicationFixture(ctx, {
      workspaceId: bruno.workspaceId,
      createdById: bruno.user.id,
      baseText: 'Bolo de outra área',
      batchId: '018f0000-0000-7000-8000-0000000b0b0b',
      targets: [
        { profileId: brunoInstagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'PUBLISHED' },
      ],
    });
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function listIds(query: string, client: HttpVerbs = ana.client): Promise<string[]> {
    const response = await client.get(`/publications${query}`).expect(200);
    return publicationListResponseSchema.parse(response.body).items.map((item) => item.id);
  }

  it('lista só as da área ativa, mais recentes primeiro, com paginação', async () => {
    const response = await ana.client.get('/publications').expect(200);
    const body: PublicationListResponse = publicationListResponseSchema.parse(response.body);
    expect(body.items.map((item) => item.id)).toEqual([
      everything.publication.id,
      tip.publication.id,
      workout.publication.id,
      cake.publication.id,
    ]);
    expect(body).toMatchObject({ page: 1, pageSize: 20, total: 4, totalPages: 1 });
    // A listagem não traz textos nem entregas.
    expect(response.body.items[0]).not.toHaveProperty('targets');
    expect(response.body.items[0]).not.toHaveProperty('texts');

    const second = await ana.client.get('/publications?pageSize=3&page=2').expect(200);
    expect(second.body).toMatchObject({ page: 2, pageSize: 3, total: 4, totalPages: 2 });
    expect((second.body as PublicationListResponse).items.map((item) => item.id)).toEqual([
      cake.publication.id,
    ]);
    expect(await listIds('?pageSize=3&page=3')).toEqual([]);
  });

  it('cada item traz contadores por grupo, destinos, métricas somadas, vídeo e quem criou', async () => {
    const response = await ana.client.get('/publications').expect(200);
    const items = publicationListResponseSchema.parse(response.body).items;
    const item = (id: string) => items.find((entry) => entry.id === id)!;

    expect(item(everything.publication.id)).toMatchObject({
      status: 'PROCESSING',
      batchId: BATCH_ID,
      mode: 'NOW',
      counts: { total: 8, queue: 4, published: 1, failed: 1, other: 2 },
      destinations: ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'FACEBOOK_REELS', 'YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      createdByName: 'Ana Leitora',
    });
    expect(item(cake.publication.id)).toMatchObject({
      status: 'PUBLISHED',
      baseText: 'Bolo de cenoura com cobertura',
      counts: { total: 2, queue: 0, published: 2, failed: 0, other: 0 },
      destinations: ['INSTAGRAM_REELS', 'FACEBOOK_REELS'],
      // Soma do que há; null quando nenhuma entrega tem o número; a coleta mais recente.
      metrics: {
        views: 15,
        likes: 2,
        comments: 1,
        shares: null,
        saves: null,
        updatedAt: collectedLate.toISOString(),
      },
      createdAt: '2026-11-09T12:00:00.000Z',
    });
    expect(item(cake.publication.id).firstPublishedAt).not.toBeNull();
    expect(item(cake.publication.id).media).toMatchObject({
      id: cake.media.id,
      originalName: 'receita-bolo.mp4',
      contentUrl: `/api/v1/media/${cake.media.id}/content`,
      durationMs: 30_000,
    });
    expect(item(cake.publication.id).media.thumbnailUrl).toMatch(
      new RegExp(`^/api/v1/media/${cake.media.id}/thumbnail\\?v=`),
    );
    expect(item(workout.publication.id)).toMatchObject({
      status: 'FAILED',
      counts: { total: 1, queue: 0, published: 0, failed: 1, other: 0 },
      metrics: { views: null, likes: null, comments: null, shares: null, saves: null, updatedAt: null },
    });
    expect(item(workout.publication.id).media.thumbnailUrl).toBeNull();
    expect(item(tip.publication.id)).toMatchObject({
      status: 'SCHEDULED',
      mode: 'SCHEDULED',
      scheduledAt: '2027-01-15T15:00:00.000Z',
      counts: { total: 1, queue: 1 },
    });
  });

  it('filtros: busca, situação, período em dias de Brasília, destino, perfil e vídeo', async () => {
    const ids = {
      everything: everything.publication.id,
      tip: tip.publication.id,
      workout: workout.publication.id,
      cake: cake.publication.id,
    };
    // Busca no texto-base e no nome do arquivo, sem diferenciar maiúsculas.
    expect(await listIds('?search=BOLO')).toEqual([ids.everything, ids.cake]);
    expect(await listIds('?search=cenoura')).toEqual([ids.cake]);
    expect(await listIds('?search=TREINO.mp4')).toEqual([ids.tip, ids.workout]);
    expect(await listIds('?search=inexistente')).toEqual([]);

    expect(await listIds('?status=FAILED')).toEqual([ids.workout]);
    expect(await listIds('?status=SCHEDULED')).toEqual([ids.tip]);
    expect(await listIds('?status=CANCELED')).toEqual([]);

    // 23:30 do dia 09 em Brasília já é dia 10 em UTC: continua contando como dia 09.
    expect(await listIds('?to=2026-11-09')).toEqual([ids.workout, ids.cake]);
    expect(await listIds('?from=2026-11-09&to=2026-11-09')).toEqual([ids.workout, ids.cake]);
    expect(await listIds('?from=2026-11-10')).toEqual([ids.everything, ids.tip]);
    expect(await listIds('?from=2026-11-10&to=2026-11-10')).toEqual([ids.tip]);
    expect(await listIds('?from=2026-11-12')).toEqual([]);

    expect(await listIds('?destination=TIKTOK_VIDEO')).toEqual([ids.everything, ids.workout]);
    expect(await listIds('?destination=YOUTUBE_SHORTS')).toEqual([ids.everything]);
    expect(await listIds(`?profileId=${facebook.profile.id}`)).toEqual([ids.everything, ids.cake]);
    expect(await listIds(`?profileId=${instagram.profile.id}`)).toEqual([ids.everything, ids.tip, ids.cake]);
    // Destino e perfil juntos valem para a mesma entrega.
    expect(await listIds(`?profileId=${instagram.profile.id}&destination=TIKTOK_VIDEO`)).toEqual([]);
    expect(await listIds(`?profileId=${tiktok.profile.id}&destination=TIKTOK_VIDEO&status=FAILED`)).toEqual([
      ids.workout,
    ]);
    expect(await listIds(`?mediaAssetId=${cake.media.id}`)).toEqual([ids.everything, ids.cake]);
    expect(await listIds(`?mediaAssetId=${cake.media.id}&search=situações&pageSize=1`)).toEqual([
      ids.everything,
    ]);

    for (const query of [
      '?status=NOPE',
      '?from=09/11/2026',
      '?pageSize=101',
      '?page=0',
      '?profileId=abc',
      '?destination=ORKUT',
    ]) {
      const response = await ana.client.get(`/publications${query}`);
      expect(response.status, query).toBe(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('detalhe: textos e entregas na ordem das telas, opções efetivas, motivo do erro e link do post', async () => {
    const response = await ana.client.get(`/publications/${everything.publication.id}`).expect(200);
    const body: PublicationDetail = publicationDetailSchema.parse(response.body);
    expect(body).toMatchObject({
      id: everything.publication.id,
      status: 'PROCESSING',
      counts: { total: 8, queue: 4, published: 1, failed: 1, other: 2 },
      createdByName: 'Ana Leitora',
    });
    expect(body.texts.map((text) => text.destination)).toEqual([
      'INSTAGRAM_REELS',
      'TIKTOK_VIDEO',
      'FACEBOOK_REELS',
      'YOUTUBE_VIDEO',
      'YOUTUBE_SHORTS',
    ]);
    expect(body.texts[1]).toMatchObject({ options: { allowComment: true }, aiGenerated: true, title: null });
    expect(body.targets.map((target) => target.destination)).toEqual([
      'INSTAGRAM_REELS',
      'INSTAGRAM_REELS',
      'TIKTOK_VIDEO',
      'TIKTOK_VIDEO',
      'FACEBOOK_REELS',
      'FACEBOOK_REELS',
      'YOUTUBE_VIDEO',
      'YOUTUBE_SHORTS',
    ]);
    const target = (profileId: string, destination: string) =>
      body.targets.find((entry) => entry.profile.id === profileId && entry.destination === destination)!;

    expect(target(instagram.profile.id, 'INSTAGRAM_REELS')).toMatchObject({
      status: 'SCHEDULED',
      options: { shareToFeed: true },
      profile: {
        kind: 'INSTAGRAM_ACCOUNT',
        network: 'INSTAGRAM',
        name: 'Ana no Insta',
        blockId: instagram.block.id,
        blockName: 'Bloco Leitura',
      },
    });
    const failed = target(tiktok.profile.id, 'TIKTOK_VIDEO');
    expect(failed).toMatchObject({
      status: 'FAILED',
      errorKind: 'AUTH',
      errorMessage: 'Conexão expirada.',
      attempts: 1,
    });
    // TikTok não tem mais opções (D15): as antigas gravadas no alvo e no texto são ignoradas.
    expect(failed.options).toEqual({});
    const canceled = body.targets.find((entry) => entry.status === 'CANCELED')!;
    expect(canceled.options).toEqual({});

    const published = target(youtube.profile.id, 'YOUTUBE_SHORTS');
    expect(published).toMatchObject({
      status: 'PUBLISHED',
      options: { privacyStatus: 'private', madeForKids: false },
    });
    expect(published.permalink).toMatch(/^https:\/\/rede\.test\/post\//);
    expect(published.publishedAt).not.toBeNull();
    expect(target(youtube.profile.id, 'YOUTUBE_VIDEO')).toMatchObject({
      status: 'SKIPPED',
      skippedReason: 'Não enviado de propósito.',
      options: { privacyStatus: 'public' },
    });
    // A entrega traz o código curto do erro e quando chegou ao fim (a tela distingue os casos por eles).
    expect(published).toMatchObject({ errorCode: null, finishedAt: published.publishedAt });
    const listed = response.body.targets as { status: string; finishedAt: string | null }[];
    const failedTarget = listed.find((item) => item.status === 'FAILED');
    expect(failedTarget).toMatchObject({ errorKind: 'AUTH', errorCode: 'recusado' });
    expect(failedTarget?.finishedAt).not.toBeNull();
    expect(failedTarget?.finishedAt).toBeDefined();
    // Detalhes do envio não saem na resposta.
    expect(JSON.stringify(response.body)).not.toMatch(/segredo-interno|platformState|externalId|TokenEnc/);

    const metrics = await ana.client.get(`/publications/${cake.publication.id}`).expect(200);
    expect(metrics.body.metrics).toEqual({
      views: 15,
      likes: 2,
      comments: 1,
      shares: null,
      saves: null,
      updatedAt: collectedLate.toISOString(),
    });
    expect(metrics.body.targets[0].metrics).toEqual({
      views: 10,
      likes: 2,
      comments: null,
      shares: null,
      saves: null,
      updatedAt: collectedEarly.toISOString(),
    });
  });

  it('lote: as publicações criadas juntas, na ordem de criação (rota estática antes de :id)', async () => {
    const response = await ana.client.get(`/publications/batches/${BATCH_ID}`).expect(200);
    const body = publicationBatchResponseSchema.parse(response.body);
    expect(body.batchId).toBe(BATCH_ID);
    expect(body.publications.map((publication) => publication.id)).toEqual([
      tip.publication.id,
      everything.publication.id,
    ]);
    expect(body.publications[1]!.targets).toHaveLength(8);

    await ana.client.get(`/publications/batches/${UNKNOWN_ID}`).expect(404);
    const invalid = await ana.client.get('/publications/batches/nao-e-uuid');
    expect(invalid.status).toBe(422);
  });

  it('isolamento entre áreas na listagem, no detalhe e no lote', async () => {
    expect(await listIds('', bruno.client)).toEqual([foreign.publication.id]);
    expect(await listIds('?search=bolo', bruno.client)).toEqual([foreign.publication.id]);
    // Filtrar por perfil ou vídeo de outra área não revela nada.
    expect(await listIds(`?profileId=${instagram.profile.id}`, bruno.client)).toEqual([]);
    expect(await listIds(`?mediaAssetId=${cake.media.id}`, bruno.client)).toEqual([]);

    for (const path of [
      `/publications/${cake.publication.id}`,
      `/publications/batches/${BATCH_ID}`,
      `/publications/${UNKNOWN_ID}`,
    ]) {
      const response = await bruno.client.get(path);
      expect(response.status, path).toBe(404);
      expect(response.body.code).toBe('NOT_FOUND');
    }
    await ana.client.get(`/publications/${foreign.publication.id}`).expect(404);
    await ana.client.get(`/publications/batches/${foreign.publication.batchId!}`).expect(404);
    expect((await ana.client.get('/publications/nao-e-uuid')).status).toBe(422);

    // ADMIN: na própria área não há nada; com o cabeçalho, opera na área do cliente.
    expect(await listIds('', admin.client)).toEqual([]);
    await admin.client.get(`/publications/${cake.publication.id}`).expect(404);
    const asAna = admin.client.inWorkspace(ana.workspaceId);
    expect(await listIds('', asAna)).toHaveLength(4);
    await asAna.get(`/publications/${cake.publication.id}`).expect(200);
    await asAna.get(`/publications/batches/${BATCH_ID}`).expect(200);
  });
});
