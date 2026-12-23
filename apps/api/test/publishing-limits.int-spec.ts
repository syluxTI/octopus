import type { Network } from '@octopus/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Profile } from '../src/generated/prisma/client.js';
import { PUBLISH_QUEUES } from '../src/infra/amqp/topology.js';
import { PublishDispatcherService } from '../src/modules/publishing/publish-dispatcher.service.js';
import { PublishWorkerService } from '../src/modules/publishing/publish-worker.service.js';
import { YOUTUBE_QUOTA_TIMEZONE, zonedDayBounds } from '../src/modules/publishing/publishing.utils.js';
import { ProviderError } from '../src/providers/provider.types.js';
import {
  createConnection,
  createGate,
  createPublishingFixture,
  createPublishingTestApp,
  createPublishMedia,
  createUser,
  pendingOutcome,
  publishedOutcome,
  type PublishingFixtureOptions,
  type PublishingTargetSpec,
  type PublishingTestApp,
  untilAborted,
  waitForPublication,
  waitForTarget,
} from './helpers/index.js';
import { inspectQueue, sleep, until } from './infra/support.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WHEN = /\d{2}\/\d{2} às \d{2}:\d{2} \(horário de Brasília\)/;

/** Limites das plataformas (RNF-04) e tetos de espera, com o fluxo inteiro ligado (agendador, filas, consumidores). */
describe('envio das publicações: limites das plataformas, tetos e prazos', () => {
  let ctx: PublishingTestApp;
  let workspaceId: string;
  let userId: string;
  let mediaId: string;
  let tuningDefaults: Record<string, unknown>;

  beforeAll(async () => {
    ctx = await createPublishingTestApp();
    const created = await createUser(ctx);
    workspaceId = created.workspaceId;
    userId = created.user.id;
    mediaId = (await createPublishMedia(ctx, { workspaceId, uploadedById: userId })).id;
    tuningDefaults = { ...ctx.tuning };
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.adapters.reset();
  });

  afterEach(() => {
    Object.assign(ctx.tuning, tuningDefaults);
  });

  const connect = (network: Network) => createConnection(ctx, { workspaceId, network });
  const publish = (targets: PublishingTargetSpec[], extra: Partial<PublishingFixtureOptions> = {}) =>
    createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets,
      ...extra,
    });
  const readTarget = (id: string) => ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id } });

  /** Entregas já publicadas pelo perfil nos momentos informados (cada uma em uma publicação). */
  async function publishedHistory(profile: Pick<Profile, 'id' | 'network'>, moments: Date[]): Promise<void> {
    for (const publishedAt of moments) {
      await publish([
        { profile, status: 'PUBLISHED', publishedAt, queuedAt: publishedAt, startedAt: publishedAt },
      ]);
    }
  }

  it('limite diário do perfil: fica aguardando com a hora da liberação e publica sozinha depois', async () => {
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    const base = Date.now();
    // 5 envios do TikTok nas últimas 24 h (o limite de rascunhos, D15): 2 publicados e 3 rascunhos entregues
    // (contados pelo `finishedAt`); o mais antigo, um rascunho, sai da janela daqui a 2,5 s.
    const oldest = new Date(base - DAY_MS + 2_500);
    await publishedHistory(tiktok.profile, [new Date(base - HOUR_MS), new Date(base - HOUR_MS)]);
    for (const finishedAt of [oldest, new Date(base - HOUR_MS), new Date(base - HOUR_MS)]) {
      await publish([
        {
          profile: tiktok.profile,
          status: 'DRAFT_SENT',
          finishedAt,
          queuedAt: finishedAt,
          startedAt: finishedAt,
        },
      ]);
    }

    const { publication, targets } = await publish([{ profile: tiktok.profile }]);
    const targetId = targets[0]!.id;
    const waiting = await waitForTarget(ctx, targetId, 'WAITING_LIMIT');
    expect(waiting).toMatchObject({ errorKind: 'RATE_LIMIT', errorCode: 'PROFILE_DAILY_LIMIT', attempts: 0 });
    expect(waiting.errorMessage).toMatch(
      /^O limite de 5 publicações em 24 horas do TikTok neste perfil foi atingido\./,
    );
    expect(waiting.errorMessage).toMatch(WHEN);
    expect(waiting.dueAt.getTime()).toBe(oldest.getTime() + DAY_MS);
    expect(ctx.adapters.callsFor(key)).toHaveLength(0);
    const open = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(open.status).toBe('PROCESSING');

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done.publishedAt!.getTime()).toBeGreaterThanOrEqual(oldest.getTime() + DAY_MS);
    expect(done).toMatchObject({ attempts: 0, errorKind: null, errorCode: null, errorMessage: null });
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
    await waitForPublication(ctx, publication.id, 'PUBLISHED');
  });

  it('dois envios simultâneos do mesmo perfil não furam o limite', async () => {
    const facebook = await connect('FACEBOOK');
    const key = facebook.profile.externalId;
    // 29 de 30 nas últimas 24 h: sobra UMA vaga para as duas entregas que vencem juntas.
    await publishedHistory(
      facebook.profile,
      Array.from({ length: 29 }, () => new Date(Date.now() - HOUR_MS)),
    );
    const gate = createGate();
    ctx.adapters.always(key, async () => {
      await gate.wait;
      return publishedOutcome();
    });
    const dueAt = new Date(Date.now() + 400);
    const first = await publish([{ profile: facebook.profile, dueAt }]);
    const second = await publish([{ profile: facebook.profile, dueAt }]);
    const ids = [first.targets[0]!.id, second.targets[0]!.id];

    // Uma passa e fica enviando; a outra espera, porque a última vaga está ocupada.
    await until(() => ctx.adapters.callsFor(key).length === 1);
    await until(async () =>
      (await Promise.all(ids.map(readTarget))).some((t) => t.errorCode === 'PROFILE_DAILY_LIMIT'),
    );
    const rows = await Promise.all(ids.map(readTarget));
    const blocked = rows.find((row) => row.errorCode === 'PROFILE_DAILY_LIMIT')!;
    const sending = rows.find((row) => row.id !== blocked.id)!;
    expect(sending.status).toBe('PUBLISHING');
    expect(blocked.errorMessage).toMatch(
      /^As últimas vagas do limite de 30 publicações em 24 horas do Facebook neste perfil estão com envios em andamento\./,
    );
    // Enquanto a primeira não termina, as novas conferências continuam barrando a segunda.
    await sleep(1_200);
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);

    gate.open();
    await waitForTarget(ctx, sending.id, 'PUBLISHED');
    // Agora são 30 publicadas: a segunda só sai quando a mais antiga completar 24 horas.
    const parked = await waitForTarget(
      ctx,
      blocked.id,
      (target) => target.status === 'WAITING_LIMIT' && target.dueAt.getTime() > Date.now() + 22 * HOUR_MS,
    );
    expect(parked.errorMessage).toMatch(/foi atingido\. A entrega volta para a fila sozinha em/);
    expect(parked.attempts).toBe(0);
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
  });

  it('teto diário de envios do projeto no YouTube: espera a virada do dia no Pacífico', async () => {
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    const warmup = await publish([{ profile: youtube.profile }]);
    await waitForTarget(ctx, warmup.targets[0]!.id, 'PUBLISHED');

    const day = zonedDayBounds(new Date(), YOUTUBE_QUOTA_TIMEZONE);
    const publishedToday = await ctx.prisma.publicationTarget.count({
      where: { network: 'YOUTUBE', status: 'PUBLISHED', publishedAt: { gte: day.start } },
    });
    ctx.tuning.youtubeDailyUploadCap = publishedToday; // a cota do dia acabou
    const { targets } = await publish([{ profile: youtube.profile, destination: 'YOUTUBE_VIDEO' }]);
    const targetId = targets[0]!.id;

    const waiting = await waitForTarget(ctx, targetId, 'WAITING_LIMIT');
    expect(waiting).toMatchObject({
      errorKind: 'RATE_LIMIT',
      errorCode: 'YOUTUBE_PROJECT_QUOTA',
      attempts: 0,
    });
    expect(waiting.errorMessage).toMatch(
      new RegExp(`^O limite diário de ${publishedToday} envios do Octopus ao YouTube foi atingido\\.`),
    );
    expect(waiting.errorMessage).toMatch(WHEN);
    expect(waiting.dueAt.getTime()).toBe(day.end.getTime());
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);

    // Virou o dia da cota: o prazo vence e a entrega sai.
    ctx.tuning.youtubeDailyUploadCap = publishedToday + 10;
    await ctx.prisma.publicationTarget.update({ where: { id: targetId }, data: { dueAt: new Date() } });
    await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(ctx.adapters.callsFor(key)).toHaveLength(2);
  });

  it('a rede acusa limite (RATE_LIMIT): espera o tempo pedido, sem contar tentativa, e publica', async () => {
    const tiktok = await connect('TIKTOK');
    const instagram = await connect('INSTAGRAM');
    const key = tiktok.profile.externalId;
    ctx.adapters.script(
      key,
      new ProviderError('RATE_LIMIT', 'O TikTok pediu para esperar', {
        retryAfterSeconds: 1.2,
        code: 'rate_limit_exceeded',
      }),
    );
    const startedAt = Date.now();
    const { publication, targets } = await publish([{ profile: tiktok.profile }]);
    const targetId = targets[0]!.id;

    const waiting = await waitForTarget(ctx, targetId, 'WAITING_LIMIT');
    expect(waiting).toMatchObject({ errorKind: 'RATE_LIMIT', errorCode: 'rate_limit_exceeded', attempts: 0 });
    expect(waiting.errorMessage).toMatch(/^O TikTok pediu para esperar\. Nova tentativa automática em /);
    expect(waiting.errorMessage).toMatch(WHEN);
    expect(waiting.dueAt.getTime()).toBeGreaterThanOrEqual(startedAt + 1_200);
    expect(waiting.dueAt.getTime()).toBeLessThan(startedAt + 6_000);

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done).toMatchObject({ attempts: 0, errorKind: null, errorMessage: null });
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.at.getTime() - calls[0]!.at.getTime()).toBeGreaterThanOrEqual(1_200);
    await waitForPublication(ctx, publication.id, 'PUBLISHED');

    // Sem a rede dizer por quanto tempo: vale a espera padrão (15 minutos).
    ctx.adapters.script(instagram.profile.externalId, new ProviderError('RATE_LIMIT', ''));
    const other = await publish([{ profile: instagram.profile }]);
    const parked = await waitForTarget(ctx, other.targets[0]!.id, 'WAITING_LIMIT');
    const wait = parked.dueAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(14 * 60_000);
    expect(wait).toBeLessThanOrEqual(15 * 60_000);
    expect(parked.errorMessage).toMatch(
      /^O Instagram limitou as publicações deste perfil\. Nova tentativa automática em /,
    );
  });

  it('teto da espera por limite: depois dele a entrega falha com o motivo', async () => {
    ctx.tuning.maxLimitWaitSeconds = 1;
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    ctx.adapters.always(
      key,
      new ProviderError('RATE_LIMIT', 'O TikTok limitou os envios desta conta.', { retryAfterSeconds: 0.5 }),
    );
    const { publication, targets } = await publish([{ profile: tiktok.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({ errorKind: 'RATE_LIMIT', errorCode: 'LIMIT_WAIT_EXCEEDED', attempts: 0 });
    expect(failed.errorMessage).toBe(
      'O TikTok limitou os envios desta conta. O limite não liberou em 1 segundo. Reenvie mais tarde.',
    );
    expect(ctx.adapters.callsFor(key).length).toBeGreaterThanOrEqual(2);
    await waitForPublication(ctx, publication.id, 'FAILED');
  });

  it('teto do tempo de processamento na rede: depois dele a entrega falha, com o estado guardado', async () => {
    ctx.tuning.maxProcessingSeconds = 1;
    const instagram = await connect('INSTAGRAM');
    const key = instagram.profile.externalId;
    ctx.adapters.always(key, pendingOutcome({ containerId: 'c-lento' }, 0.3));
    const { targets } = await publish([{ profile: instagram.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({ errorKind: 'UNKNOWN', errorCode: 'PROCESSING_TIMEOUT', attempts: 0 });
    expect(failed.errorMessage).toBe(
      'O Instagram não concluiu o processamento do vídeo em 1 segundo. ' +
        'Confira no perfil se o vídeo foi publicado antes de reenviar.',
    );
    expect(failed.platformState).toEqual({ containerId: 'c-lento' });
    expect(ctx.adapters.callsFor(key).length).toBeGreaterThanOrEqual(3);
  });

  it('envio longo: o prazo é renovado enquanto o envio anda e ninguém mais assume a entrega', async () => {
    // Prazo de 1,2 s renovado a cada 0,2 s; o envio leva 2,5 s (sem a renovação, a entrega voltaria para a fila).
    ctx.tuning.publishLeaseSeconds = 1.2;
    ctx.tuning.heartbeatSeconds = 0.2;
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    ctx.adapters.script(key, async () => {
      await sleep(2_500);
      return publishedOutcome();
    });
    const { targets } = await publish([{ profile: youtube.profile }]);
    const targetId = targets[0]!.id;

    await until(() => ctx.adapters.callsFor(key).length === 1);
    const leases = new Set<number>();
    for (let sample = 0; sample < 8; sample += 1) {
      const row = await readTarget(targetId);
      if (row.status === 'PUBLISHING') leases.add(row.dueAt.getTime());
      await sleep(250);
    }
    expect(leases.size).toBeGreaterThanOrEqual(3);

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done.attempts).toBe(0);
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
  });

  it('perdeu a entrega no meio do envio: interrompe, não grava nada e a retomada usa o estado', async () => {
    ctx.tuning.heartbeatSeconds = 0.2;
    const instagram = await connect('INSTAGRAM');
    const key = instagram.profile.externalId;
    let interrupted = false;
    ctx.adapters.script(key, async (input) => {
      await input.saveState({ containerId: 'c-77' });
      try {
        return await untilAborted(input.signal);
      } finally {
        interrupted = input.signal.aborted;
      }
    });
    const { targets } = await publish([{ profile: instagram.profile }]);
    const targetId = targets[0]!.id;
    await until(() => ctx.adapters.callsFor(key).length === 1);

    // Como se o prazo tivesse vencido e o agendador já tivesse recolocado a entrega na fila.
    await ctx.prisma.publicationTarget.update({
      where: { id: targetId },
      data: { status: 'QUEUED', dueAt: new Date(Date.now() + 1_500) },
    });
    await until(() => interrupted, 5_000, 'o envio ser interrompido');
    const requeued = await readTarget(targetId);
    expect(requeued).toMatchObject({ status: 'QUEUED', attempts: 0, errorKind: null, publishedAt: null });
    expect(requeued.platformState).toEqual({ containerId: 'c-77' });

    // O prazo da fila vence, a mensagem é publicada de novo e o envio continua de onde parou.
    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done.attempts).toBe(0);
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.state).toEqual({ containerId: 'c-77' });
  });

  it('nada foi para a fila morta', async () => {
    for (const queue of PUBLISH_QUEUES) {
      expect((await inspectQueue(ctx.config.env.AMQP_PREFIX, queue)).dead, `fila morta de ${queue}`).toBe(0);
    }
  });
});

describe('envio das publicações: encerramento do processo', () => {
  let ctx: PublishingTestApp;

  beforeAll(async () => {
    ctx = await createPublishingTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('interrompe os envios em andamento e devolve as entregas ao agendador, com o estado', async () => {
    const { workspaceId, user } = await createUser(ctx);
    const media = await createPublishMedia(ctx, { workspaceId, uploadedById: user.id });
    const youtube = await createConnection(ctx, { workspaceId, network: 'YOUTUBE' });
    const key = youtube.profile.externalId;
    let interrupted = false;
    ctx.adapters.script(key, async (input) => {
      await input.saveState({ uploadSession: 'sessao-em-andamento', sentBytes: 2_048 });
      try {
        return await untilAborted(input.signal);
      } finally {
        interrupted = input.signal.aborted;
      }
    });
    const { publication, targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: user.id,
      mediaAssetId: media.id,
      targets: [{ profile: youtube.profile }],
    });
    const targetId = targets[0]!.id;
    const worker = ctx.app.get(PublishWorkerService);
    await until(() => ctx.adapters.callsFor(key).length === 1 && worker.inFlightCount === 1);

    // O que o encerramento do app faz, nesta ordem: o agendador para e os envios são interrompidos.
    await ctx.app.get(PublishDispatcherService).onModuleDestroy();
    const before = Date.now();
    await worker.onModuleDestroy();
    expect(Date.now() - before).toBeLessThan(2_000);

    expect(interrupted).toBe(true);
    expect(worker.inFlightCount).toBe(0);
    const released = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: targetId } });
    // Continua "publicando", com o prazo vencido: o agendador (deste ou de outro processo) recoloca na fila.
    expect(released).toMatchObject({ status: 'PUBLISHING', attempts: 0, errorKind: null, publishedAt: null });
    expect(released.dueAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(released.platformState).toEqual({ uploadSession: 'sessao-em-andamento', sentBytes: 2_048 });
    const open = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(open.status).toBe('PROCESSING');

    // Mensagem que chega com o processo encerrando não é assumida.
    expect(await worker.handle({ targetId })).toBe('released');
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
    for (const queue of PUBLISH_QUEUES) {
      expect((await inspectQueue(ctx.config.env.AMQP_PREFIX, queue)).dead).toBe(0);
    }
  });
});
