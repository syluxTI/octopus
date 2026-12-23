/**
 * DASHBOARD (Onda 4) — GET /dashboard/summary, /dashboard/timeseries e /dashboard/top-videos pelo HTTP real,
 * com PostgreSQL e Redis de verdade. Os números de cada teste saem de linhas diárias gravadas direto no banco.
 */
import {
  addDays,
  appDay,
  type DashboardSummary,
  dashboardSummarySchema,
  type DashboardTimeseries,
  dashboardTimeseriesSchema,
  type DashboardTopVideos,
  dashboardTopVideosSchema,
  type Destination,
  DESTINATIONS,
  monthRange,
  type TargetStatus,
} from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Profile, Publication, PublicationTarget } from '../src/generated/prisma/client.js';
import { MetricsCollectorService } from '../src/modules/metrics/metrics-collector.service.js';
import { METRICS_DISPATCH_JOB_NAME } from '../src/modules/metrics/metrics-dispatcher.service.js';
import { MetricsNotifierService } from '../src/modules/metrics/metrics-notifier.service.js';
import { simulatedPostMetrics } from '../src/providers/simulation/simulation.metrics.js';
import { SchedulerService } from '../src/worker/scheduler.service.js';
import {
  anonymous,
  type ConnectionFixture,
  createBlock,
  createConnection,
  createLoggedUser,
  createPublishingFixture,
  createPublishMedia,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';
import {
  addProfileDay,
  addTargetDay,
  clearDashboardCache,
  createPublishedTarget,
} from './helpers/metrics.js';

const NOVEMBER = 'from=2026-11-01&to=2026-11-30';
const ZERO_COUNTS = { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, engagements: 0 };
const ZERO_TOTALS = { ...ZERO_COUNTS, followersGained: 0, deliveries: 0, videos: 0 };

let ctx: TestApp;
let ana: LoggedUser;
let bia: LoggedUser;
let admin: LoggedUser;
let block1: { id: string };
let block2: { id: string };
let ig: ConnectionFixture;
let tt: ConnectionFixture;
let yt: ConnectionFixture;
let fb: ConnectionFixture;
let biaProfile: ConnectionFixture;
/** Publicações da área da Ana, por apelido. */
const videos: Record<string, Publication> = {};

interface TargetSpec {
  profile: Pick<Profile, 'id' | 'network'>;
  destination?: Destination;
  status?: TargetStatus;
  publishedAt?: string;
}

/** Publicação com as entregas pedidas, criadas (createdAt) em `createdAt`. */
async function publish(
  owner: LoggedUser,
  baseText: string,
  createdAt: string,
  specs: TargetSpec[],
  mediaAssetId?: string,
): Promise<{ publication: Publication; targets: PublicationTarget[] }> {
  const fixture = await createPublishingFixture(ctx, {
    workspaceId: owner.workspaceId,
    createdById: owner.user.id,
    baseText,
    ...(mediaAssetId ? { mediaAssetId } : {}),
    targets: specs.map((spec, index) => ({
      profile: spec.profile,
      ...(spec.destination ? { destination: spec.destination } : {}),
      status: spec.status ?? 'PUBLISHED',
      ...(spec.publishedAt
        ? { publishedAt: new Date(spec.publishedAt), externalId: `post-${baseText}-${index}` }
        : {}),
    })),
  });
  await ctx.prisma.publicationTarget.updateMany({
    where: { publicationId: fixture.publication.id },
    data: { createdAt: new Date(createdAt) },
  });
  return fixture;
}

async function summary(
  client: Pick<LoggedUser['client'], 'get'>,
  query = NOVEMBER,
): Promise<DashboardSummary> {
  const response = await client.get(`/dashboard/summary?${query}`).expect(200);
  return dashboardSummarySchema.parse(response.body);
}

async function timeseries(
  client: Pick<LoggedUser['client'], 'get'>,
  query = NOVEMBER,
): Promise<DashboardTimeseries> {
  const response = await client.get(`/dashboard/timeseries?${query}`).expect(200);
  return dashboardTimeseriesSchema.parse(response.body);
}

async function topVideos(
  client: Pick<LoggedUser['client'], 'get'>,
  query = NOVEMBER,
): Promise<DashboardTopVideos> {
  const response = await client.get(`/dashboard/top-videos?${query}`).expect(200);
  return dashboardTopVideosSchema.parse(response.body);
}

beforeAll(async () => {
  ctx = await createTestApp();
  ana = await createLoggedUser(ctx, 'CLIENT');
  bia = await createLoggedUser(ctx, 'CLIENT');
  admin = await createLoggedUser(ctx, 'ADMIN');
  const workspaceId = ana.workspaceId;

  block1 = await createBlock(ctx, workspaceId);
  block2 = await createBlock(ctx, workspaceId);
  ig = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM', block: block1 });
  tt = await createConnection(ctx, { workspaceId, network: 'TIKTOK', block: block1 });
  yt = await createConnection(ctx, { workspaceId, network: 'YOUTUBE', block: block2 });
  fb = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', block: block2 });

  // ── Vídeos da Ana ─────────────────────────────────────────────────────────
  // Setembro: só para os limites do período anterior (2 a 31/10) e do atual.
  const september = await publish(ana, 'Vídeo de setembro', '2026-09-25T15:00:00Z', [
    { profile: tt.profile, publishedAt: '2026-09-25T15:00:00Z' },
  ]);
  await addTargetDay(ctx, september.targets[0]!, '2026-10-01', { views: 9999, likes: 999 });
  await addTargetDay(ctx, september.targets[0]!, '2026-10-02', { views: 50, likes: 5 });
  await addTargetDay(ctx, september.targets[0]!, '2026-12-01', { views: 7777, likes: 777 });

  const old = await publish(ana, 'Vídeo antigo', '2026-10-20T15:00:00Z', [
    { profile: ig.profile, publishedAt: '2026-10-20T15:00:00Z' },
  ]);
  await addTargetDay(ctx, old.targets[0]!, '2026-10-20', {
    views: 1000,
    likes: 100,
    comments: 10,
    shares: 5,
    saves: 20,
  });
  await addTargetDay(ctx, old.targets[0]!, '2026-10-31', {
    views: 200,
    likes: 20,
    comments: 2,
    shares: 1,
    saves: 4,
  });
  await addTargetDay(ctx, old.targets[0]!, '2026-11-01', {
    views: 300,
    likes: 30,
    comments: 3,
    shares: 2,
    saves: 6,
  });
  await addTargetDay(
    ctx,
    old.targets[0]!,
    '2026-11-30',
    { views: 40, likes: 4, comments: 0, shares: 0, saves: 1 },
    new Date('2026-11-30T21:07:08.000Z'),
  );

  // Publicado em outubro, sem alcance nenhum em novembro.
  const flat = await publish(ana, 'Sem alcance', '2026-10-10T15:00:00Z', [
    { profile: tt.profile, publishedAt: '2026-10-10T15:00:00Z' },
  ]);
  await addTargetDay(ctx, flat.targets[0]!, '2026-11-22', { views: 0, likes: 0, comments: 0, shares: 0 });

  const media = await createPublishMedia(ctx, { workspaceId, uploadedById: ana.user.id });
  await ctx.prisma.mediaAsset.update({
    where: { id: media.id },
    data: { thumbnailKey: 'miniaturas/um.jpg' },
  });
  const one = await publish(
    ana,
    'Vídeo um',
    '2026-11-05T15:00:00Z',
    [
      { profile: ig.profile, publishedAt: '2026-11-05T15:00:00Z' },
      { profile: tt.profile, publishedAt: '2026-11-05T15:00:00Z' },
      { profile: yt.profile, destination: 'YOUTUBE_SHORTS', publishedAt: '2026-11-05T15:00:00Z' },
    ],
    media.id,
  );
  await addTargetDay(ctx, one.targets[0]!, '2026-11-05', {
    views: 500,
    likes: 50,
    comments: 5,
    shares: 4,
    saves: 10,
  });
  await addTargetDay(ctx, one.targets[0]!, '2026-11-06', {
    views: 250,
    likes: 20,
    comments: 1,
    shares: 0,
    saves: 2,
  });
  await addTargetDay(ctx, one.targets[1]!, '2026-11-05', {
    views: 2000,
    likes: 300,
    comments: 30,
    shares: 40,
  });
  await addTargetDay(ctx, one.targets[1]!, '2026-11-20', {
    views: 1000,
    likes: 100,
    comments: 10,
    shares: 10,
  });
  await addTargetDay(ctx, one.targets[2]!, '2026-11-06', { views: 800, likes: 60, comments: 6, shares: 3 });

  const two = await publish(ana, 'Vídeo dois', '2026-11-12T15:00:00Z', [
    { profile: ig.profile, publishedAt: '2026-11-12T15:00:00Z' },
    // 02h30 UTC do dia 13 = 23h30 do dia 12 em Brasília.
    { profile: fb.profile, publishedAt: '2026-11-13T02:30:00Z' },
    { profile: yt.profile, destination: 'YOUTUBE_VIDEO', status: 'FAILED' },
  ]);
  await addTargetDay(ctx, two.targets[0]!, '2026-11-12', {
    views: 100,
    likes: 90,
    comments: 40,
    shares: 30,
    saves: 50,
  });
  await addTargetDay(ctx, two.targets[1]!, '2026-11-13', { views: 60, likes: 6, comments: 1, shares: 1 });

  await publish(ana, 'Agendado', '2026-11-25T15:00:00Z', [
    { profile: tt.profile, status: 'SCHEDULED' },
    { profile: fb.profile, status: 'CANCELED' },
  ]);

  // Virada do mês em Brasília: 02h59m59 UTC de 1º/12 ainda é 30/11; 03h00 já é 1º/12.
  const edge = await publish(ana, 'Virada do mês', '2026-11-30T20:00:00Z', [
    { profile: ig.profile, publishedAt: '2026-12-01T02:59:59Z' },
    { profile: tt.profile, publishedAt: '2026-12-01T03:00:00Z' },
  ]);

  Object.assign(videos, {
    september: september.publication,
    old: old.publication,
    flat: flat.publication,
    one: one.publication,
    two: two.publication,
    edge: edge.publication,
  });

  // ── Seguidores dos perfis da Ana ──────────────────────────────────────────
  await addProfileDay(ctx, ig.profile, '2026-10-31', { followers: 1000, gained: 10 });
  await addProfileDay(ctx, ig.profile, '2026-11-01', { followers: 1020, gained: 20 });
  await addProfileDay(ctx, ig.profile, '2026-11-15', { followers: 1050, gained: 30 });
  await addProfileDay(ctx, tt.profile, '2026-11-05', { followers: 5000, gained: 0 });
  await addProfileDay(ctx, tt.profile, '2026-11-06', { followers: 5100, gained: 100 });
  await addProfileDay(ctx, yt.profile, '2026-11-10', { followers: 300, gained: -5 });
  await addProfileDay(ctx, fb.profile, '2026-10-15', { followers: 800, gained: 8 });
  await addProfileDay(ctx, fb.profile, '2026-12-01', { followers: 899, gained: 99 });

  // ── Outra área (Bia): nada disto pode aparecer para a Ana ─────────────────
  biaProfile = await createConnection(ctx, { workspaceId: bia.workspaceId, network: 'TIKTOK' });
  const foreign = await publish(bia, 'Vídeo da Bia', '2026-11-08T15:00:00Z', [
    { profile: biaProfile.profile, publishedAt: '2026-11-08T15:00:00Z' },
  ]);
  await addTargetDay(ctx, foreign.targets[0]!, '2026-11-08', {
    views: 90000,
    likes: 9000,
    comments: 900,
    shares: 90,
  });
  await addProfileDay(ctx, biaProfile.profile, '2026-11-08', { followers: 70000, gained: 7000 });
  videos['foreign'] = foreign.publication;
});

afterAll(async () => {
  await ctx.close();
});

describe('GET /dashboard/summary', () => {
  it('totais do período, período anterior de mesmo tamanho e quebra pelos cinco destinos', async () => {
    const body = await summary(ana.client);

    expect(body.period).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(body.previousPeriod).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(body.totals).toEqual({
      views: 5050,
      likes: 660,
      comments: 96,
      shares: 90,
      saves: 69,
      engagements: 915,
      followersGained: 145,
      // Inclui a entrega das 23h59 de 30/11 (Brasília) e deixa de fora a da meia-noite de 1º/12.
      deliveries: 6,
      videos: 3,
    });
    // 1º/10 (fora) e 2/10 (dentro) marcam o começo do período anterior.
    expect(body.previous).toEqual({
      views: 1250,
      likes: 125,
      comments: 12,
      shares: 6,
      saves: 24,
      engagements: 167,
      followersGained: 18,
      deliveries: 2,
      videos: 2,
    });

    expect(body.byDestination.map((item) => item.destination)).toEqual([...DESTINATIONS]);
    const of = (destination: Destination) =>
      body.byDestination.find((item) => item.destination === destination);
    const trend = (points: Record<number, number>): number[] =>
      Array.from({ length: 14 }, (_, index) => points[index] ?? 0);
    expect(of('INSTAGRAM_REELS')).toEqual({
      destination: 'INSTAGRAM_REELS',
      views: 1190,
      likes: 194,
      comments: 49,
      shares: 36,
      saves: 69,
      engagements: 348,
      deliveries: 3,
      profiles: 1,
      // Últimos 14 dias do período (17 a 30/11): só o dia 30 teve ganho.
      trend: trend({ 13: 40 }),
    });
    expect(of('TIKTOK_VIDEO')).toEqual({
      destination: 'TIKTOK_VIDEO',
      views: 3000,
      likes: 400,
      comments: 40,
      shares: 50,
      saves: 0,
      engagements: 490,
      deliveries: 1,
      profiles: 1,
      trend: trend({ 3: 1000 }),
    });
    expect(of('FACEBOOK_REELS')).toEqual({
      destination: 'FACEBOOK_REELS',
      views: 60,
      likes: 6,
      comments: 1,
      shares: 1,
      saves: 0,
      engagements: 8,
      deliveries: 1,
      profiles: 1,
      trend: trend({}),
    });
    // O canal do YouTube aceita os dois destinos; a entrega de vídeo longo falhou.
    expect(of('YOUTUBE_VIDEO')).toEqual({
      destination: 'YOUTUBE_VIDEO',
      ...ZERO_COUNTS,
      deliveries: 0,
      profiles: 1,
      trend: trend({}),
    });
    expect(of('YOUTUBE_SHORTS')).toMatchObject({
      views: 800,
      likes: 60,
      engagements: 69,
      deliveries: 1,
      profiles: 1,
    });

    // Entregas CRIADAS em novembro, por situação.
    expect(body.deliveryStatus).toEqual({ total: 10, published: 7, failed: 1, queue: 1, other: 1 });
    expect(body.updatedAt).toBe('2026-11-30T21:07:08.000Z');
  });

  it('`unavailable`: o que cada destino não fornece, para a tela mostrar "não disponível" em vez de zero', async () => {
    const all = await summary(ana.client);
    expect(all.unavailable).toEqual({
      views: [],
      likes: [],
      comments: [],
      shares: [],
      saves: DESTINATIONS.filter((destination) => destination !== 'INSTAGRAM_REELS'),
      followers: [],
    });

    expect((await summary(ana.client, `${NOVEMBER}&destination=INSTAGRAM_REELS`)).unavailable.saves).toEqual(
      [],
    );
    expect((await summary(ana.client, `${NOVEMBER}&destination=YOUTUBE_SHORTS`)).unavailable.saves).toEqual([
      'YOUTUBE_SHORTS',
    ]);
  });

  it('filtro de destino: só ele na quebra; seguidores valem para os perfis daquela rede', async () => {
    const tiktok = await summary(ana.client, `${NOVEMBER}&destination=TIKTOK_VIDEO`);

    expect(tiktok.totals).toEqual({
      views: 3000,
      likes: 400,
      comments: 40,
      shares: 50,
      saves: 0,
      engagements: 490,
      followersGained: 100,
      deliveries: 1,
      videos: 1,
    });
    expect(tiktok.previous).toMatchObject({
      views: 50,
      likes: 5,
      followersGained: 0,
      deliveries: 1,
      videos: 1,
    });
    expect(tiktok.byDestination).toHaveLength(1);
    expect(tiktok.byDestination[0]).toMatchObject({ destination: 'TIKTOK_VIDEO', views: 3000, profiles: 1 });
    expect(tiktok.deliveryStatus).toEqual({ total: 3, published: 2, failed: 0, queue: 1, other: 0 });

    const shorts = await summary(ana.client, `${NOVEMBER}&destination=YOUTUBE_SHORTS`);
    expect(shorts.totals).toMatchObject({ views: 800, followersGained: -5, deliveries: 1, videos: 1 });
    // O vídeo longo que falhou é do mesmo canal, mas de outro destino.
    expect(shorts.deliveryStatus).toEqual({ total: 1, published: 1, failed: 0, queue: 0, other: 0 });
  });

  it('filtro de bloco: só os perfis daquele bloco', async () => {
    const first = await summary(ana.client, `${NOVEMBER}&blockId=${block1.id}`);

    expect(first.totals).toMatchObject({
      views: 4190,
      saves: 69,
      followersGained: 150,
      deliveries: 4,
      videos: 3,
    });
    expect(first.byDestination.map((item) => item.profiles)).toEqual([1, 1, 0, 0, 0]);
    expect(first.previous).toMatchObject({ views: 1250, followersGained: 10 });

    const second = await summary(ana.client, `${NOVEMBER}&blockId=${block2.id}`);
    expect(second.totals).toMatchObject({ views: 860, followersGained: -5, deliveries: 2, videos: 2 });
    expect(second.byDestination.map((item) => item.profiles)).toEqual([0, 0, 1, 1, 1]);
    expect(second.previous).toMatchObject({ views: 0, followersGained: 8 });
    expect(second.deliveryStatus).toEqual({ total: 4, published: 2, failed: 1, queue: 0, other: 1 });
  });

  it('filtro de perfil, e filtros combinados', async () => {
    const channel = await summary(ana.client, `${NOVEMBER}&profileId=${yt.profile.id}`);
    expect(channel.totals).toEqual({
      views: 800,
      likes: 60,
      comments: 6,
      shares: 3,
      saves: 0,
      engagements: 69,
      followersGained: -5,
      deliveries: 1,
      videos: 1,
    });
    expect(channel.byDestination.map((item) => item.profiles)).toEqual([0, 0, 0, 1, 1]);
    expect(channel.deliveryStatus).toEqual({ total: 2, published: 1, failed: 1, queue: 0, other: 0 });

    const page = await summary(ana.client, `${NOVEMBER}&blockId=${block2.id}&destination=FACEBOOK_REELS`);
    expect(page.totals).toMatchObject({
      views: 60,
      engagements: 8,
      followersGained: 0,
      deliveries: 1,
      videos: 1,
    });
    expect(page.previous.followersGained).toBe(8);

    // Perfil de uma rede com destino de outra: nada casa.
    const mismatch = await summary(
      ana.client,
      `${NOVEMBER}&profileId=${ig.profile.id}&destination=TIKTOK_VIDEO`,
    );
    expect(mismatch.totals).toEqual(ZERO_TOTALS);
    // Perfil fora do bloco pedido: idem.
    const outside = await summary(ana.client, `${NOVEMBER}&profileId=${ig.profile.id}&blockId=${block2.id}`);
    expect(outside.totals).toEqual(ZERO_TOTALS);
  });

  it('período padrão: o mês atual (Brasília); só `from` ou só `to` completam com o mês deles', async () => {
    const month = monthRange(appDay(new Date()));
    const body = await summary(ana.client, '');
    expect(body.period).toEqual(month);
    const days = (Date.parse(month.to) - Date.parse(month.from)) / 86_400_000 + 1;
    expect(body.previousPeriod).toEqual({ from: addDays(month.from, -days), to: addDays(month.from, -1) });

    expect((await summary(ana.client, 'from=2026-11-10')).period).toEqual({
      from: '2026-11-10',
      to: '2026-11-30',
    });
    expect((await summary(ana.client, 'to=2026-11-10')).period).toEqual({
      from: '2026-11-01',
      to: '2026-11-10',
    });
  });

  it('um dia só: o anterior é a véspera; período sem coleta responde zerado e sem `updatedAt`', async () => {
    const day = await summary(ana.client, 'from=2026-11-06&to=2026-11-06');
    expect(day.previousPeriod).toEqual({ from: '2026-11-05', to: '2026-11-05' });
    expect(day.totals).toMatchObject({ views: 1050, followersGained: 100, deliveries: 0, videos: 0 });
    expect(day.previous).toMatchObject({ views: 2500, followersGained: 0, deliveries: 3, videos: 1 });
    expect(day.byDestination[0]?.trend).toEqual([250]);

    const empty = await summary(ana.client, 'from=2026-03-01&to=2026-03-31');
    expect(empty.totals).toEqual(ZERO_TOTALS);
    expect(empty.previous).toEqual(ZERO_TOTALS);
    expect(empty.deliveryStatus).toEqual({ total: 0, published: 0, failed: 0, queue: 0, other: 0 });
    expect(empty.updatedAt).toBeNull();
    expect(empty.byDestination).toHaveLength(5);
    expect(empty.byDestination[0]?.trend).toEqual(Array.from({ length: 14 }, () => 0));
  });

  it('validação do período e dos filtros: 422', async () => {
    for (const query of [
      'from=2026-11-20&to=2026-11-10',
      'from=2025-01-01&to=2026-06-01',
      'from=2026-01-01&to=2027-01-02',
      'from=2026-13-01',
      'from=ontem',
      'to=2026-02-30',
      'destination=TWITTER',
      'blockId=abc',
      'profileId=123',
    ]) {
      for (const route of ['summary', 'timeseries', 'top-videos']) {
        const response = await ana.client.get(`/dashboard/${route}?${query}`);
        expect(response.status, `${route}?${query}`).toBe(422);
        expect(response.body, `${route}?${query}`).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
    }

    // Exatamente o máximo (366 dias) é aceito.
    expect((await summary(ana.client, 'from=2026-01-01&to=2027-01-01')).period.to).toBe('2027-01-01');
  });
});

describe('GET /dashboard/timeseries', () => {
  it('um item por dia do período, sem buracos: dia sem dado sai zerado', async () => {
    const body = await timeseries(ana.client);

    expect(body.period).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(body.days).toHaveLength(30);
    expect(body.days.map((day) => day.date)).toEqual(
      Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`),
    );
    const of = (date: string) => body.days.find((day) => day.date === date);

    expect(of('2026-11-01')).toEqual({
      date: '2026-11-01',
      views: 300,
      likes: 30,
      comments: 3,
      shares: 2,
      saves: 6,
      engagements: 41,
      followersGained: 20,
      deliveries: 0,
    });
    expect(of('2026-11-02')).toEqual({
      date: '2026-11-02',
      ...ZERO_COUNTS,
      followersGained: 0,
      deliveries: 0,
    });
    expect(of('2026-11-05')).toEqual({
      date: '2026-11-05',
      views: 2500,
      likes: 350,
      comments: 35,
      shares: 44,
      saves: 10,
      engagements: 439,
      followersGained: 0,
      deliveries: 3,
    });
    expect(of('2026-11-06')).toMatchObject({
      views: 1050,
      engagements: 92,
      followersGained: 100,
      deliveries: 0,
    });
    expect(of('2026-11-10')).toEqual({
      date: '2026-11-10',
      ...ZERO_COUNTS,
      followersGained: -5,
      deliveries: 0,
    });
    // A fanpage publicou às 23h30 de Brasília do dia 12 (já dia 13 em UTC).
    expect(of('2026-11-12')).toMatchObject({ views: 100, engagements: 210, deliveries: 2 });
    expect(of('2026-11-13')).toMatchObject({ views: 60, engagements: 8, deliveries: 0 });
    expect(of('2026-11-30')).toMatchObject({ views: 40, engagements: 5, deliveries: 1 });

    // A série fecha com os totais do resumo.
    const totals = (await summary(ana.client)).totals;
    const sum = (pick: (day: (typeof body.days)[number]) => number): number =>
      body.days.reduce((total, day) => total + pick(day), 0);
    expect(sum((day) => day.views)).toBe(totals.views);
    expect(sum((day) => day.engagements)).toBe(totals.engagements);
    expect(sum((day) => day.followersGained)).toBe(totals.followersGained);
    expect(sum((day) => day.deliveries)).toBe(totals.deliveries);
  });

  it('respeita os filtros de destino, bloco e perfil', async () => {
    const instagram = await timeseries(
      ana.client,
      'from=2026-11-01&to=2026-11-06&destination=INSTAGRAM_REELS',
    );
    expect(instagram.days).toHaveLength(6);
    expect(instagram.days[0]).toMatchObject({ date: '2026-11-01', views: 300, followersGained: 20 });
    expect(instagram.days[4]).toMatchObject({
      date: '2026-11-05',
      views: 500,
      followersGained: 0,
      deliveries: 1,
    });
    expect(instagram.days[5]).toMatchObject({ date: '2026-11-06', views: 250, followersGained: 0 });

    const second = await timeseries(ana.client, `from=2026-11-05&to=2026-11-06&blockId=${block2.id}`);
    expect(second.days).toEqual([
      { date: '2026-11-05', ...ZERO_COUNTS, followersGained: 0, deliveries: 1 },
      {
        date: '2026-11-06',
        views: 800,
        likes: 60,
        comments: 6,
        shares: 3,
        saves: 0,
        engagements: 69,
        followersGained: 0,
        deliveries: 0,
      },
    ]);

    const tiktok = await timeseries(ana.client, `from=2026-11-05&to=2026-11-06&profileId=${tt.profile.id}`);
    expect(tiktok.days.map((day) => [day.views, day.followersGained, day.deliveries])).toEqual([
      [2000, 0, 1],
      [0, 100, 0],
    ]);
  });
});

describe('GET /dashboard/top-videos', () => {
  it('ordena por visualizações ganhas no período (padrão) e traz o vídeo, a miniatura e o melhor destino', async () => {
    const body = await topVideos(ana.client);

    expect(body.period).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(body.items.map((item) => item.baseText)).toEqual([
      'Vídeo um',
      'Vídeo antigo',
      'Vídeo dois',
      'Sem alcance',
    ]);

    const one = videos['one'] as Publication;
    expect(body.items[0]).toEqual({
      publicationId: one.id,
      baseText: 'Vídeo um',
      mediaAssetId: one.mediaAssetId,
      thumbnailUrl: expect.stringMatching(
        new RegExp(`^/api/v1/media/${one.mediaAssetId}/thumbnail\\?v=[a-z0-9]+$`),
      ) as string,
      durationMs: 30_000,
      firstPublishedAt: '2026-11-05T15:00:00.000Z',
      views: 4550,
      likes: 530,
      comments: 52,
      shares: 57,
      saves: 12,
      engagements: 651,
      deliveries: 3,
      bestDestination: 'TIKTOK_VIDEO',
    });
    // Publicado em outubro: conta o que GANHOU em novembro.
    expect(body.items[1]).toMatchObject({
      views: 340,
      engagements: 46,
      deliveries: 1,
      bestDestination: 'INSTAGRAM_REELS',
      thumbnailUrl: null,
      firstPublishedAt: '2026-10-20T15:00:00.000Z',
    });
    // A entrega que falhou não conta como perfil publicado.
    expect(body.items[2]).toMatchObject({
      views: 160,
      engagements: 218,
      deliveries: 2,
      bestDestination: 'INSTAGRAM_REELS',
    });
    expect(body.items[3]).toMatchObject({ views: 0, engagements: 0, deliveries: 1, bestDestination: null });
  });

  it('ordenação por engajamentos e limite', async () => {
    const byEngagement = await topVideos(ana.client, `${NOVEMBER}&sort=engagements`);
    expect(byEngagement.items.map((item) => item.baseText)).toEqual([
      'Vídeo um',
      'Vídeo dois',
      'Vídeo antigo',
      'Sem alcance',
    ]);

    expect((await topVideos(ana.client, `${NOVEMBER}&limit=1`)).items.map((item) => item.baseText)).toEqual([
      'Vídeo um',
    ]);
    const two = await topVideos(ana.client, `${NOVEMBER}&sort=engagements&limit=2`);
    expect(two.items.map((item) => item.baseText)).toEqual(['Vídeo um', 'Vídeo dois']);

    for (const query of ['limit=0', 'limit=51', 'limit=dez', 'sort=likes']) {
      const response = await ana.client.get(`/dashboard/top-videos?${NOVEMBER}&${query}`);
      expect(response.status, query).toBe(422);
      expect(response.body, query).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
  });

  it('com filtros, soma só o que está dentro deles (números, perfis publicados e melhor destino)', async () => {
    const instagram = await topVideos(ana.client, `${NOVEMBER}&destination=INSTAGRAM_REELS`);
    expect(
      instagram.items.map((item) => [item.baseText, item.views, item.deliveries, item.bestDestination]),
    ).toEqual([
      ['Vídeo um', 750, 1, 'INSTAGRAM_REELS'],
      ['Vídeo antigo', 340, 1, 'INSTAGRAM_REELS'],
      ['Vídeo dois', 100, 1, 'INSTAGRAM_REELS'],
    ]);

    const page = await topVideos(ana.client, `${NOVEMBER}&profileId=${fb.profile.id}`);
    expect(
      page.items.map((item) => [item.baseText, item.views, item.deliveries, item.bestDestination]),
    ).toEqual([['Vídeo dois', 60, 1, 'FACEBOOK_REELS']]);

    const second = await topVideos(ana.client, `${NOVEMBER}&blockId=${block2.id}`);
    expect(
      second.items.map((item) => [item.baseText, item.views, item.deliveries, item.bestDestination]),
    ).toEqual([
      ['Vídeo um', 800, 1, 'YOUTUBE_SHORTS'],
      ['Vídeo dois', 60, 1, 'FACEBOOK_REELS'],
    ]);

    expect((await topVideos(ana.client, 'from=2026-03-01&to=2026-03-31')).items).toEqual([]);
  });
});

describe('isolamento entre áreas e perfis de acesso', () => {
  it('cada cliente vê só a própria área', async () => {
    const mine = await summary(bia.client);
    expect(mine.totals).toMatchObject({
      views: 90000,
      likes: 9000,
      followersGained: 7000,
      deliveries: 1,
      videos: 1,
    });
    expect((await topVideos(bia.client)).items.map((item) => item.baseText)).toEqual(['Vídeo da Bia']);
    expect((await timeseries(bia.client, 'from=2026-11-08&to=2026-11-08')).days[0]).toMatchObject({
      views: 90000,
    });

    // Os totais da Ana (conferidos acima) não incluem nada da Bia.
    const foreign = videos['foreign'] as Publication;
    expect((await topVideos(ana.client)).items.map((item) => item.publicationId)).not.toContain(foreign.id);
  });

  it('bloco ou perfil de outra área no filtro: resposta zerada, sem revelar nada', async () => {
    for (const filter of [`profileId=${biaProfile.profile.id}`, `blockId=${biaProfile.block.id}`]) {
      const body = await summary(ana.client, `${NOVEMBER}&${filter}`);
      expect(body.totals, filter).toEqual(ZERO_TOTALS);
      expect(body.previous, filter).toEqual(ZERO_TOTALS);
      expect(
        body.byDestination.every((item) => item.views === 0 && item.profiles === 0),
        filter,
      ).toBe(true);
      expect(body.deliveryStatus.total, filter).toBe(0);
      expect(body.updatedAt, filter).toBeNull();

      expect((await topVideos(ana.client, `${NOVEMBER}&${filter}`)).items, filter).toEqual([]);
      const series = await timeseries(ana.client, `${NOVEMBER}&${filter}`);
      expect(
        series.days.every((day) => day.views === 0 && day.followersGained === 0 && day.deliveries === 0),
        filter,
      ).toBe(true);
    }
  });

  it('os dois perfis de acesso entram; o administrador vê a área em que está operando', async () => {
    expect((await summary(admin.client)).totals).toEqual(ZERO_TOTALS);
    expect((await summary(admin.client.inWorkspace(ana.workspaceId))).totals.views).toBe(5050);
    expect((await topVideos(admin.client.inWorkspace(bia.workspaceId))).items).toHaveLength(1);
    expect((await timeseries(admin.client.inWorkspace(ana.workspaceId))).days).toHaveLength(30);

    // Cliente não troca de área pelo cabeçalho.
    expect((await summary(bia.client.inWorkspace(ana.workspaceId))).totals.views).toBe(90000);
  });

  it('sem sessão: 401 nas três rotas', async () => {
    for (const route of ['summary', 'timeseries', 'top-videos']) {
      const response = await anonymous(ctx).get(`/dashboard/${route}?${NOVEMBER}`);
      expect(response.status, route).toBe(401);
    }
  });
});

describe('cache do Dashboard', () => {
  it('responde do cache por área + filtros até chegarem métricas novas (derrubada)', async () => {
    const carla = await createLoggedUser(ctx, 'CLIENT');
    const profile = await createConnection(ctx, { workspaceId: carla.workspaceId, network: 'INSTAGRAM' });
    const { targets } = await publish(carla, 'Vídeo da Carla', '2026-11-03T15:00:00Z', [
      { profile: profile.profile, publishedAt: '2026-11-03T15:00:00Z' },
    ]);
    await addTargetDay(ctx, targets[0]!, '2026-11-03', { views: 100, likes: 10 });

    expect((await summary(carla.client)).totals.views).toBe(100);
    expect((await timeseries(carla.client)).days[2]?.views).toBe(100);
    expect((await topVideos(carla.client)).items[0]?.views).toBe(100);

    // Chegam números novos ao banco sem passar pela coleta: as respostas guardadas continuam valendo...
    await addTargetDay(ctx, targets[0]!, '2026-11-04', { views: 900, likes: 90 });
    expect((await summary(carla.client)).totals.views).toBe(100);
    expect((await timeseries(carla.client)).days[3]?.views).toBe(0);
    expect((await topVideos(carla.client)).items[0]?.views).toBe(100);
    // ...mas só para os mesmos filtros: outra combinação é outra chave.
    expect((await summary(carla.client, `${NOVEMBER}&destination=INSTAGRAM_REELS`)).totals.views).toBe(1000);
    expect((await topVideos(carla.client, `${NOVEMBER}&sort=engagements`)).items[0]?.views).toBe(1000);
    // O cache de uma área não serve a outra.
    expect((await summary(ana.client)).totals.views).toBe(5050);

    await clearDashboardCache(ctx, carla.workspaceId);

    expect((await summary(carla.client)).totals.views).toBe(1000);
    expect((await timeseries(carla.client)).days[3]?.views).toBe(900);
    expect((await topVideos(carla.client)).items[0]?.views).toBe(1000);
  });

  it('a coleta derruba o cache: com a simulação das redes, o Dashboard mostra os números na consulta seguinte', async () => {
    const dora = await createLoggedUser(ctx, 'CLIENT');
    const connection = await createConnection(ctx, { workspaceId: dora.workspaceId, network: 'TIKTOK' });
    const ageSeconds = 3 * 24 * 3600;
    const target = await createPublishedTarget(ctx, {
      workspaceId: dora.workspaceId,
      createdById: dora.user.id,
      profile: connection.profile,
      publishedAt: new Date(Date.now() - ageSeconds * 1000),
    });
    // Sem datas: o mês atual, onde a coleta de agora grava o ganho.
    expect((await summary(dora.client, '')).totals.views).toBe(0);

    // Este app usa o registro real de adaptadores com PROVIDERS_SIMULATION=true: nada sai para a internet.
    await expect(
      ctx.app.get(MetricsCollectorService).handle({ kind: 'target', id: target.id }),
    ).resolves.toBe('collected');
    await expect(
      ctx.app.get(MetricsCollectorService).handle({ kind: 'profile', id: connection.profile.id }),
    ).resolves.toBe('collected');
    await ctx.app.get(MetricsNotifierService).flushAll();

    const body = await summary(dora.client, '');
    const low = simulatedPostMetrics(target.externalId, ageSeconds);
    const high = simulatedPostMetrics(target.externalId, ageSeconds + 120);
    expect(low.views).toBeGreaterThan(0);
    expect(body.totals.views).toBeGreaterThanOrEqual(low.views);
    expect(body.totals.views).toBeLessThanOrEqual(high.views);
    expect(body.totals.likes).toBeGreaterThanOrEqual(low.likes);
    // O TikTok não fornece salvamentos, nem na simulação.
    expect(body.totals.saves).toBe(0);
    expect(
      (await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: target.id } })).saves,
    ).toBeNull();
    // Primeira medição do perfil: ganho 0.
    expect(body.totals.followersGained).toBe(0);
    expect(body.updatedAt).not.toBeNull();
    expect((await topVideos(dora.client, '')).items[0]).toMatchObject({ bestDestination: 'TIKTOK_VIDEO' });
  });

  it('com METRICS_ENABLED=false o agendador da coleta não é registrado', () => {
    expect(ctx.config.env.METRICS_ENABLED).toBe(false);
    expect(ctx.app.get(SchedulerService).jobNames).not.toContain(METRICS_DISPATCH_JOB_NAME);
  });
});
