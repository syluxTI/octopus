import type { Network } from '@octopus/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AmqpPublishError, AmqpService } from '../src/infra/amqp/amqp.service.js';
import { MediaPurgedError } from '../src/modules/media/media-access.js';
import { PUBLISH_QUEUE_BY_NETWORK, PUBLISH_QUEUES } from '../src/infra/amqp/topology.js';
import {
  AUDIT_TARGET_FAILED,
  AUDIT_TARGET_PUBLISHED,
  PublishWorkerService,
} from '../src/modules/publishing/publish-worker.service.js';
import { ProviderError } from '../src/providers/provider.types.js';
import {
  captureRealtime,
  type CreateConnectionOptions,
  createConnection,
  createGate,
  createPublishingFixture,
  createPublishingTestApp,
  createPublishMedia,
  createUser,
  createWorkspace,
  inMinutes,
  pendingOutcome,
  publishedOutcome,
  type PublishingFixtureOptions,
  type PublishingTargetSpec,
  type PublishingTestApp,
  waitForPublication,
  waitForTarget,
} from './helpers/index.js';
import { inspectQueue, sleep, until } from './infra/support.js';

const VIDEO = Buffer.from('conteudo-do-video-de-teste');

/**
 * Envio das publicações de ponta a ponta: agendador + filas `publicar.*` (RabbitMQ real) + consumidores, com as
 * redes trocadas por adaptadores falsos. As publicações nascem direto no banco, como a API as deixaria.
 */
describe('envio das publicações (agendador e consumidores)', () => {
  let ctx: PublishingTestApp;
  let worker: PublishWorkerService;
  let amqp: AmqpService;
  let workspaceId: string;
  let userId: string;
  let mediaId: string;
  let realtime: Awaited<ReturnType<typeof captureRealtime>>;
  let tuningDefaults: Record<string, unknown>;

  beforeAll(async () => {
    ctx = await createPublishingTestApp({ PUBLISH_MAX_ATTEMPTS: '3' });
    worker = ctx.app.get(PublishWorkerService);
    amqp = ctx.app.get(AmqpService);
    const created = await createUser(ctx);
    workspaceId = created.workspaceId;
    userId = created.user.id;
    mediaId = (await createPublishMedia(ctx, { workspaceId, uploadedById: userId, content: VIDEO })).id;
    realtime = await captureRealtime(ctx);
    tuningDefaults = { ...ctx.tuning };
  });

  afterAll(async () => {
    realtime.stop();
    await ctx.close();
  });

  beforeEach(() => {
    ctx.adapters.reset();
    ctx.oauth.reset();
    realtime.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(ctx.tuning, tuningDefaults);
  });

  const connect = (network: Network, extra: Partial<CreateConnectionOptions> = {}) =>
    createConnection(ctx, { workspaceId, network, ...extra });

  const publish = (targets: PublishingTargetSpec[], extra: Partial<PublishingFixtureOptions> = {}) =>
    createPublishingFixture(ctx, {
      workspaceId,
      createdById: userId,
      mediaAssetId: mediaId,
      targets,
      ...extra,
    });

  const readTarget = (id: string) => ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id } });
  const readPublication = (id: string) => ctx.prisma.publication.findUniqueOrThrow({ where: { id } });
  const targetStatuses = (targetId: string) =>
    realtime.events.flatMap((event) =>
      event.type === 'target.updated' && event.targetId === targetId ? [event.status] : [],
    );

  it('publica agora em vários perfis e redes em paralelo e fecha a publicação como publicada', async () => {
    const instagram = await connect('INSTAGRAM');
    const facebook = await connect('FACEBOOK', { pages: 2 });
    const tiktok = await connect('TIKTOK');
    const youtube = await connect('YOUTUBE');
    const keys = new Set(
      [instagram.profile, ...facebook.profiles, tiktok.profile, youtube.profile].map(
        (profile) => profile.externalId,
      ),
    );
    // Cada chamada só termina depois que TODAS chegaram: se os envios fossem um de cada vez, nenhum terminaria.
    const arrived = () => ctx.adapters.calls.filter((call) => keys.has(call.profileExternalId)).length;
    for (const key of keys) {
      ctx.adapters.always(key, async () => {
        await until(() => arrived() === 6, 8_000, 'as seis chamadas chegarem juntas');
        return publishedOutcome();
      });
    }

    const { publication, targets } = await publish([
      { profile: instagram.profile },
      { profile: facebook.profiles[0]! },
      { profile: facebook.profiles[1]! },
      { profile: tiktok.profile, options: { allowComment: true } },
      { profile: youtube.profile },
      { profile: youtube.profile, destination: 'YOUTUBE_VIDEO' },
    ]);
    expect(publication.status).toBe('PROCESSING');

    const done = await Promise.all(targets.map((target) => waitForTarget(ctx, target.id, 'PUBLISHED')));
    for (const target of done) {
      expect(target.externalId).toMatch(/^post-\d+$/);
      expect(target.permalink).toMatch(/^https:\/\/rede\.test\/post\/\d+$/);
      expect(target).toMatchObject({ attempts: 0, errorKind: null, errorCode: null, errorMessage: null });
      expect(target.queuedAt).not.toBeNull();
      expect(target.startedAt).not.toBeNull();
      expect(target.finishedAt).toEqual(target.publishedAt);
      // Primeira coleta de métricas: FIRST_METRICS_DELAY_SECONDS depois de publicado.
      expect(target.nextMetricsAt!.getTime() - target.publishedAt!.getTime()).toBe(600_000);
    }
    const final = await waitForPublication(ctx, publication.id, 'PUBLISHED');
    expect(final).toMatchObject({ targetsTotal: 6, targetsPublished: 6, targetsFailed: 0 });
    expect(final.finishedAt).not.toBeNull();
    expect(final.firstPublishedAt).not.toBeNull();

    // O que cada adaptador recebeu: token do perfil, texto do destino, opções efetivas e o vídeo.
    const page = ctx.adapters.callsFor(facebook.profiles[1]!.externalId)[0]!;
    expect(page.accessToken).toBe(facebook.tokens.pageTokens[1]);
    expect(page.destination).toBe('FACEBOOK_REELS');
    const tiktokCall = ctx.adapters.callsFor(tiktok.profile.externalId)[0]!;
    expect(tiktokCall.accessToken).toBe(tiktok.tokens.accessToken);
    expect(tiktokCall.state).toBeNull();
    expect(tiktokCall.text).toEqual({ title: null, body: 'Legenda de teste para TIKTOK_VIDEO #octopus' });
    // TikTok como rascunho (D15): sem opções; as antigas gravadas são ignoradas.
    expect(tiktokCall.options).toEqual({});
    const youtubeCalls = ctx.adapters.callsFor(youtube.profile.externalId);
    expect(youtubeCalls.map((call) => call.destination).sort()).toEqual(['YOUTUBE_SHORTS', 'YOUTUBE_VIDEO']);
    expect(youtubeCalls[0]!.text.title).toBe('Título de teste');
    expect(youtubeCalls[0]!.options).toMatchObject({ privacyStatus: 'public', madeForKids: false });
    expect(tiktokCall.media).toMatchObject({ sizeBytes: VIDEO.length, mimeType: 'video/mp4', width: 1080 });
    const chunks: Buffer[] = [];
    for await (const chunk of await tiktokCall.input.media.openStream()) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(VIDEO)).toBe(true);

    // A tela foi avisada de cada passo, e a publicação também.
    await until(() => targets.every((target) => targetStatuses(target.id).includes('PUBLISHED')));
    for (const target of targets) {
      expect(targetStatuses(target.id)).toEqual(['QUEUED', 'PUBLISHING', 'PUBLISHED']);
    }
    await realtime.waitFor(
      (event) => event.type === 'publication.updated' && event.publicationId === publication.id,
    );

    // Auditoria: um registro por entrega publicada, sem usuário e sem nada sensível.
    const audits = await ctx.prisma.auditLog.findMany({
      where: { action: AUDIT_TARGET_PUBLISHED, entityId: { in: targets.map((target) => target.id) } },
    });
    expect(audits).toHaveLength(6);
    expect(audits[0]).toMatchObject({ workspaceId, userId: null, entity: 'publication_target' });
    const dump = JSON.stringify(audits.map((audit) => audit.meta));
    for (const secret of [
      tiktok.tokens.accessToken,
      youtube.tokens.accessToken,
      ...facebook.tokens.pageTokens,
    ]) {
      expect(dump).not.toContain(secret);
    }
  });

  it('texto próprio da entrega (variação por perfil) substitui por inteiro o texto do destino', async () => {
    const youtube = await connect('YOUTUBE');
    const first = await connect('TIKTOK');
    const second = await connect('TIKTOK');
    for (const profile of [youtube.profile, first.profile, second.profile]) {
      ctx.adapters.always(profile.externalId, publishedOutcome());
    }
    // Nasce com o horário no futuro para os textos próprios serem gravados antes de o agendador pegar.
    const { publication, targets } = await publish(
      [
        { profile: youtube.profile, destination: 'YOUTUBE_SHORTS', options: { privacyStatus: 'unlisted' } },
        { profile: first.profile },
        { profile: second.profile },
      ],
      { mode: 'SCHEDULED', scheduledAt: inMinutes(60) },
    );
    const [onYoutube, withOwnText] = targets;
    await ctx.prisma.publicationTarget.update({
      where: { id: onYoutube!.id },
      data: { textTitle: 'Título só deste canal', textBody: 'Descrição só deste canal' },
    });
    await ctx.prisma.publicationTarget.update({
      where: { id: withOwnText!.id },
      data: { textBody: 'Legenda sugerida só deste perfil #variação' },
    });
    await ctx.prisma.publicationTarget.updateMany({
      where: { publicationId: publication.id },
      data: { dueAt: new Date() },
    });
    await waitForPublication(ctx, publication.id, 'PUBLISHED');

    const callOf = (externalId: string) =>
      ctx.adapters.calls.find((call) => call.profileExternalId === externalId);
    // YouTube: título e descrição próprios; as opções continuam vindo do destino e da entrega.
    expect(callOf(youtube.profile.externalId)?.text).toEqual({
      title: 'Título só deste canal',
      body: 'Descrição só deste canal',
    });
    expect(callOf(youtube.profile.externalId)?.options).toMatchObject({ privacyStatus: 'unlisted' });
    // TikTok (rascunho): a legenda sugerida também é a da entrega; sem título próprio, o título é nulo.
    expect(callOf(first.profile.externalId)?.text).toEqual({
      title: null,
      body: 'Legenda sugerida só deste perfil #variação',
    });
    // Entrega sem texto próprio: vale o texto do destino.
    expect(callOf(second.profile.externalId)?.text).toEqual({
      title: null,
      body: 'Legenda de teste para TIKTOK_VIDEO #octopus',
    });
  });

  it('agendada só sai no horário', async () => {
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    const scheduledAt = new Date(Date.now() + 1_500);
    const { publication, targets } = await publish([{ profile: tiktok.profile }], {
      mode: 'SCHEDULED',
      scheduledAt,
    });
    const targetId = targets[0]!.id;
    expect(publication.status).toBe('SCHEDULED');

    await sleep(800);
    expect(ctx.adapters.callsFor(key)).toHaveLength(0);
    expect((await readTarget(targetId)).status).toBe('SCHEDULED');
    expect((await readPublication(publication.id)).status).toBe('SCHEDULED');

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
    expect(ctx.adapters.callsFor(key)[0]!.at.getTime()).toBeGreaterThanOrEqual(scheduledAt.getTime());
    expect(done.queuedAt!.getTime()).toBeGreaterThanOrEqual(scheduledAt.getTime());
    await waitForPublication(ctx, publication.id, 'PUBLISHED');
  });

  it('uma rede falhando não segura as outras, e a publicação fecha como parcial', async () => {
    const instagram = await connect('INSTAGRAM');
    const tiktok = await connect('TIKTOK');
    const youtube = await connect('YOUTUBE');
    const gate = createGate();
    ctx.adapters.script(instagram.profile.externalId, async () => {
      await gate.wait;
      throw new ProviderError('CONTENT', 'O Instagram recusou o vídeo: formato não aceito.', {
        code: '2207026',
      });
    });
    const { publication, targets } = await publish([
      { profile: instagram.profile },
      { profile: tiktok.profile },
      { profile: youtube.profile },
    ]);

    await waitForTarget(ctx, targets[1]!.id, 'PUBLISHED');
    await waitForTarget(ctx, targets[2]!.id, 'PUBLISHED');
    // O Instagram segue enviando enquanto as outras redes já terminaram.
    await until(() => ctx.adapters.callsFor(instagram.profile.externalId).length === 1);
    expect((await readTarget(targets[0]!.id)).status).toBe('PUBLISHING');
    expect((await readPublication(publication.id)).status).toBe('PROCESSING');

    gate.open();
    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: '2207026',
      errorMessage: 'O Instagram recusou o vídeo: formato não aceito.',
      attempts: 0,
      publishedAt: null,
    });
    expect(failed.finishedAt).not.toBeNull();
    const final = await waitForPublication(ctx, publication.id, 'PARTIAL');
    expect(final).toMatchObject({ targetsTotal: 3, targetsPublished: 2, targetsFailed: 1 });
    await until(() => targetStatuses(targets[0]!.id).includes('FAILED'));

    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: AUDIT_TARGET_FAILED, entityId: targets[0]!.id },
    });
    expect(audit).toMatchObject({ workspaceId, userId: null, entity: 'publication_target' });
    expect(audit.meta).toMatchObject({
      publicationId: publication.id,
      destination: 'INSTAGRAM_REELS',
      errorKind: 'CONTENT',
      reason: 'O Instagram recusou o vídeo: formato não aceito.',
    });
  });

  it('falha passageira ganha novas tentativas com espera e termina publicada', async () => {
    ctx.tuning.retryBaseSeconds = 0.7;
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    ctx.adapters.script(
      key,
      new ProviderError('TRANSIENT', 'O TikTok não respondeu a tempo.', { code: '504' }),
      new ProviderError('TRANSIENT', 'O TikTok não respondeu a tempo.', { code: '504' }),
    );
    const { publication, targets } = await publish([{ profile: tiktok.profile }]);
    const targetId = targets[0]!.id;

    // Depois da primeira falha: volta para "agendada" com o motivo e o prazo da próxima tentativa.
    const retrying = await waitForTarget(ctx, targetId, (target) => target.attempts === 1);
    expect(retrying).toMatchObject({
      status: 'SCHEDULED',
      errorKind: 'TRANSIENT',
      errorCode: '504',
      errorMessage: 'O TikTok não respondeu a tempo.',
    });
    expect(retrying.dueAt.getTime()).toBeGreaterThan(Date.now());
    expect((await readPublication(publication.id)).status).toBe('PROCESSING');

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done).toMatchObject({ attempts: 2, errorKind: null, errorCode: null, errorMessage: null });
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.at.getTime() - calls[0]!.at.getTime()).toBeGreaterThanOrEqual(700);
    expect(calls[2]!.at.getTime() - calls[1]!.at.getTime()).toBeGreaterThanOrEqual(700);
    await waitForPublication(ctx, publication.id, 'PUBLISHED');
    await until(() => targetStatuses(targetId).includes('PUBLISHED'));
    expect(targetStatuses(targetId).filter((status) => status === 'SCHEDULED')).toHaveLength(2);
  });

  it('tentativas esgotadas terminam em erro, com o motivo', async () => {
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    ctx.adapters.always(
      key,
      new ProviderError('TRANSIENT', 'O YouTube está fora do ar.', { httpStatus: 503 }),
    );
    const { publication, targets } = await publish([{ profile: youtube.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({
      attempts: 3,
      errorKind: 'TRANSIENT',
      errorMessage: 'O YouTube está fora do ar. Foram feitas 3 tentativas.',
    });
    expect(failed.finishedAt).not.toBeNull();
    expect(ctx.adapters.callsFor(key)).toHaveLength(3);
    const final = await waitForPublication(ctx, publication.id, 'FAILED');
    expect(final).toMatchObject({ targetsPublished: 0, targetsFailed: 1 });
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: AUDIT_TARGET_FAILED, entityId: targets[0]!.id },
    });
    expect(audit.meta).toMatchObject({ attempts: 3, errorKind: 'TRANSIENT' });
  });

  it('exceção que não veio classificada pela rede é tratada como passageira, com mensagem genérica', async () => {
    ctx.tuning.retryBaseSeconds = 0.7;
    const facebook = await connect('FACEBOOK');
    const key = facebook.profile.externalId;
    ctx.adapters.script(key, new Error('ECONNRESET ao gravar em /var/octopus/segredo-interno'));
    const { targets } = await publish([{ profile: facebook.profile }]);

    const retrying = await waitForTarget(ctx, targets[0]!.id, (target) => target.attempts === 1);
    expect(retrying).toMatchObject({ status: 'SCHEDULED', errorKind: 'TRANSIENT', errorCode: 'INTERNAL' });
    expect(retrying.errorMessage).toBe(
      'Não foi possível concluir o envio para o Facebook por uma falha interna.',
    );
    const done = await waitForTarget(ctx, targets[0]!.id, 'PUBLISHED');
    expect(done.attempts).toBe(1);
  });

  it('rede ainda processando: é chamada de novo com o estado, sem contar tentativa', async () => {
    const instagram = await connect('INSTAGRAM');
    const key = instagram.profile.externalId;
    const gate = createGate();
    ctx.adapters.script(key, pendingOutcome({ containerId: 'c-1' }, 0.3), async () => {
      await gate.wait;
      return pendingOutcome({ containerId: 'c-1', checks: 2 }, 0.1);
    });
    const { publication, targets } = await publish([{ profile: instagram.profile }]);
    const targetId = targets[0]!.id;

    // Segunda chamada em andamento: a primeira já deixou o estado gravado e a entrega segue "publicando".
    await until(() => ctx.adapters.callsFor(key).length === 2);
    const processing = await readTarget(targetId);
    expect(processing).toMatchObject({ status: 'PUBLISHING', attempts: 0, errorKind: null });
    expect(processing.platformState).toEqual({ containerId: 'c-1' });
    expect((await readPublication(publication.id)).status).toBe('PROCESSING');

    gate.open();
    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(done.attempts).toBe(0);
    expect(done.platformState).toEqual({ containerId: 'c-1', checks: 2 });
    const calls = ctx.adapters.callsFor(key);
    expect(calls.map((call) => call.state)).toEqual([
      null,
      { containerId: 'c-1' },
      { containerId: 'c-1', checks: 2 },
    ]);
    expect(calls[1]!.at.getTime() - calls[0]!.at.getTime()).toBeGreaterThanOrEqual(300);
  });

  it('o estado do adaptador é gravado na hora e nunca é apagado', async () => {
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    let savedDuringCall: unknown;
    ctx.adapters.script(key, async (input) => {
      await input.saveState({ uploadSession: 'sessao-1', sentBytes: 512 });
      savedDuringCall = (await readTarget(targetId)).platformState;
      throw new ProviderError('TRANSIENT', 'A conexão caiu no meio do envio.');
    });
    const { targets } = await publish([{ profile: youtube.profile }]);
    const targetId = targets[0]!.id;

    const done = await waitForTarget(ctx, targetId, 'PUBLISHED');
    expect(savedDuringCall).toEqual({ uploadSession: 'sessao-1', sentBytes: 512 });
    const calls = ctx.adapters.callsFor(key);
    expect(calls.map((call) => call.state)).toEqual([null, { uploadSession: 'sessao-1', sentBytes: 512 }]);
    expect(done.attempts).toBe(1);
    // Mesmo publicada, o estado continua lá.
    expect(done.platformState).toEqual({ uploadSession: 'sessao-1', sentBytes: 512 });
  });

  it('mensagem repetida ou atrasada é ignorada: a entrega é publicada uma vez só', async () => {
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    const gate = createGate();
    ctx.adapters.script(key, async () => {
      await gate.wait;
      return publishedOutcome();
    });
    // Já na fila, com o prazo do consumidor longe de vencer: só as mensagens abaixo a movimentam.
    const { targets } = await publish([
      {
        profile: tiktok.profile,
        status: 'QUEUED',
        queuedAt: new Date(),
        dueAt: new Date(Date.now() + 60_000),
      },
    ]);
    const targetId = targets[0]!.id;
    const queue = PUBLISH_QUEUE_BY_NETWORK.TIKTOK;
    for (let copy = 0; copy < 3; copy += 1) await amqp.publish(queue, { targetId });

    await until(() => ctx.adapters.callsFor(key).length === 1);
    // Com o envio em andamento, outra execução não entra.
    expect(await worker.handle({ targetId })).toBe('busy');
    await sleep(300);
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);

    gate.open();
    await waitForTarget(ctx, targetId, 'PUBLISHED');
    await until(() => worker.inFlightCount === 0);
    expect(await worker.handle({ targetId })).toBe('ignored');
    await amqp.publish(queue, { targetId });
    await until(async () => (await inspectQueue(ctx.config.env.AMQP_PREFIX, queue)).ready === 0);
    await sleep(200);
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
    expect((await readTarget(targetId)).status).toBe('PUBLISHED');
  });

  it('consumidor que morreu no meio do envio: a entrega é retomada com o estado gravado', async () => {
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    const startedAt = new Date(Date.now() - 10 * 60_000);
    const state = { uploadSession: 'sessao-7', sentBytes: 1_024 };
    const { publication, targets } = await publish([
      {
        profile: youtube.profile,
        status: 'PUBLISHING',
        dueAt: new Date(Date.now() - 1_000), // o prazo de quem tinha assumido venceu
        queuedAt: startedAt,
        startedAt,
        platformState: state,
      },
    ]);

    const done = await waitForTarget(ctx, targets[0]!.id, 'PUBLISHED');
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.state).toEqual(state);
    expect(done.attempts).toBe(0);
    expect(done.startedAt).toEqual(startedAt);
    expect(done.queuedAt).toEqual(startedAt);
    expect(done.platformState).toEqual(state);
    await waitForPublication(ctx, publication.id, 'PUBLISHED');
  });

  it('mensagem perdida ou RabbitMQ fora do ar: nada se perde, a entrega volta para a fila', async () => {
    const instagram = await connect('INSTAGRAM');
    const tiktok = await connect('TIKTOK');
    const facebook = await connect('FACEBOOK');

    // 1) Ficou QUEUED sem ninguém assumir (a mensagem se perdeu) e o prazo venceu.
    const queuedAt = new Date(Date.now() - 5 * 60_000);
    const lost = await publish([
      { profile: instagram.profile, status: 'QUEUED', queuedAt, dueAt: new Date(Date.now() - 1_000) },
    ]);
    const recovered = await waitForTarget(ctx, lost.targets[0]!.id, 'PUBLISHED');
    expect(recovered.queuedAt).toEqual(queuedAt);
    expect(ctx.adapters.callsFor(instagram.profile.externalId)).toHaveLength(1);

    // 2) RabbitMQ indisponível: a entrega fica onde está, sem erro; quando ele volta, sai.
    const health = vi.spyOn(amqp, 'checkHealth').mockResolvedValue(false);
    const waiting = await publish([{ profile: tiktok.profile }]);
    await sleep(700);
    expect(await readTarget(waiting.targets[0]!.id)).toMatchObject({
      status: 'SCHEDULED',
      attempts: 0,
      errorKind: null,
    });
    expect(ctx.adapters.callsFor(tiktok.profile.externalId)).toHaveLength(0);
    health.mockRestore();
    await waitForTarget(ctx, waiting.targets[0]!.id, 'PUBLISHED');

    // 3) A mensagem não foi aceita pelo RabbitMQ depois de a entrega virar QUEUED: é publicada de novo em seguida.
    const original = amqp.publish.bind(amqp);
    const flaky = await publish([{ profile: facebook.profile, dueAt: new Date(Date.now() + 500) }]);
    const flakyId = flaky.targets[0]!.id;
    let refused = 0;
    vi.spyOn(amqp, 'publish').mockImplementation(async (queue, message) => {
      if (refused === 0 && 'targetId' in message && message.targetId === flakyId) {
        refused += 1;
        throw new AmqpPublishError(queue, 'sem confirmação do RabbitMQ a tempo');
      }
      return original(queue, message);
    });
    const published = await waitForTarget(ctx, flakyId, 'PUBLISHED');
    expect(refused).toBe(1);
    expect(published.attempts).toBe(0);
    expect(ctx.adapters.callsFor(facebook.profile.externalId)).toHaveLength(1);
  });

  it('a rede recusa o token e não há como renovar: conexão expirada e entrega com erro', async () => {
    const instagram = await connect('INSTAGRAM');
    const key = instagram.profile.externalId;
    ctx.adapters.script(
      key,
      new ProviderError('AUTH', 'O Instagram recusou o acesso desta conta.', { code: '190' }),
    );
    const { publication, targets } = await publish([{ profile: instagram.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({
      errorKind: 'AUTH',
      errorCode: '190',
      errorMessage: 'O Instagram recusou o acesso desta conta.',
      attempts: 0,
    });
    expect(ctx.adapters.callsFor(key)).toHaveLength(1);
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: instagram.account.id } });
    expect(account).toMatchObject({
      status: 'EXPIRED',
      statusReason: 'O Instagram recusou o acesso desta conta.',
    });
    const profile = await ctx.prisma.profile.findUniqueOrThrow({ where: { id: instagram.profile.id } });
    expect(profile.status).toBe('EXPIRED');
    await waitForPublication(ctx, publication.id, 'FAILED');
    await realtime.waitFor((event) => event.type === 'connection.updated');
  });

  it('a rede recusa o token mas aceita renovar: tenta de novo na hora, sem contar tentativa', async () => {
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    ctx.adapters.script(key, new ProviderError('AUTH', 'O token do TikTok venceu no meio do envio.'));
    const { targets } = await publish([{ profile: tiktok.profile }]);

    const done = await waitForTarget(ctx, targets[0]!.id, 'PUBLISHED');
    expect(done).toMatchObject({ attempts: 0, errorKind: null, errorMessage: null });
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.accessToken).toBe(tiktok.tokens.accessToken);
    expect(calls[1]!.accessToken).not.toBe(tiktok.tokens.accessToken);
    expect(ctx.oauth.of('TIKTOK').calls.refresh).toHaveLength(1);
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: tiktok.account.id } });
    expect(account.status).toBe('ACTIVE');
    // Só os passos normais: nenhuma volta para "agendada" no meio.
    await until(() => targetStatuses(targets[0]!.id).includes('PUBLISHED'));
    expect(targetStatuses(targets[0]!.id)).toEqual(['QUEUED', 'PUBLISHING', 'PUBLISHED']);
  });

  it('a rede recusa de novo o token recém-renovado: erro de conexão, sem repetir para sempre', async () => {
    const youtube = await connect('YOUTUBE');
    const key = youtube.profile.externalId;
    ctx.adapters.always(key, new ProviderError('AUTH', 'O YouTube não aceitou o acesso deste canal.'));
    const { targets } = await publish([{ profile: youtube.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    expect(failed).toMatchObject({ errorKind: 'AUTH', attempts: 0 });
    expect(ctx.adapters.callsFor(key)).toHaveLength(2);
    expect(ctx.oauth.of('YOUTUBE').calls.refresh).toHaveLength(1);
  });

  it('falha passageira ao renovar o acesso antes do envio segue a regra de nova tentativa', async () => {
    ctx.tuning.retryBaseSeconds = 0.7;
    // Token de acesso quase vencido: as credenciais são renovadas na hora, e a primeira renovação falha.
    const youtube = await connect('YOUTUBE', { accessTokenExpiresAt: inMinutes(2) });
    const key = youtube.profile.externalId;
    ctx.oauth
      .of('YOUTUBE')
      .failNext('refresh', new ProviderError('TRANSIENT', 'O Google não respondeu a tempo.'));
    const { targets } = await publish([{ profile: youtube.profile }]);

    const retrying = await waitForTarget(ctx, targets[0]!.id, (target) => target.attempts === 1);
    expect(retrying).toMatchObject({
      status: 'SCHEDULED',
      errorKind: 'TRANSIENT',
      errorMessage: 'O Google não respondeu a tempo.',
    });
    expect(ctx.adapters.callsFor(key)).toHaveLength(0);

    const done = await waitForTarget(ctx, targets[0]!.id, 'PUBLISHED');
    expect(done.attempts).toBe(1);
    const calls = ctx.adapters.callsFor(key);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.accessToken).not.toBe(youtube.tokens.accessToken);
    expect(ctx.oauth.of('YOUTUBE').calls.refresh).toHaveLength(2);
  });

  it('conferências antes de chamar a rede: conexão expirada, perfil desconectado e perfil desligado', async () => {
    const reason = 'O acesso ao Instagram expirou ou foi revogado. Reconecte a conta.';
    const expired = await connect('INSTAGRAM', { status: 'EXPIRED', statusReason: reason });
    const disconnected = await connect('TIKTOK', { profile: { name: 'Loja do Centro' } });
    const disabled = await connect('YOUTUBE', { profile: { name: 'Canal da Loja', enabled: false } });
    await ctx.prisma.profile.update({
      where: { id: disconnected.profile.id },
      data: { socialAccountId: null, blockId: null, removedAt: new Date() },
    });
    const { publication, targets } = await publish([
      { profile: expired.profile },
      { profile: disconnected.profile },
      { profile: disabled.profile },
    ]);

    const [first, second, third] = await Promise.all(
      targets.map((target) => waitForTarget(ctx, target.id, 'FAILED')),
    );
    expect(first).toMatchObject({ errorKind: 'AUTH', errorMessage: reason, attempts: 0 });
    expect(second).toMatchObject({ errorKind: 'AUTH', errorCode: 'PROFILE_DISCONNECTED' });
    expect(second!.errorMessage).toBe(
      'O perfil Loja do Centro foi desconectado antes do envio. ' +
        'Conecte a conta do TikTok de novo na aba Conexões e reenvie.',
    );
    expect(third).toMatchObject({ errorKind: 'PERMISSION', errorCode: 'PROFILE_DISABLED' });
    expect(third!.errorMessage).toBe(
      'O perfil Canal da Loja foi desligado na aba Conexões antes do envio. Ligue o perfil e reenvie.',
    );
    for (const connection of [expired, disconnected, disabled]) {
      expect(ctx.adapters.callsFor(connection.profile.externalId)).toHaveLength(0);
    }
    const final = await waitForPublication(ctx, publication.id, 'FAILED');
    expect(final.targetsFailed).toBe(3);
  });

  it('vídeo com o arquivo removido para liberar espaço (P6): erro de conteúdo próprio, sem nova tentativa', async () => {
    const message = 'O arquivo deste vídeo foi removido para liberar espaço; envie o vídeo de novo para publicar.';
    const purge = (id: string) =>
      ctx.prisma.mediaAsset.update({ where: { id }, data: { purgedAt: new Date() } });
    const newMedia = async () =>
      (await createPublishMedia(ctx, { workspaceId, uploadedById: userId, content: VIDEO })).id;

    // 1) Removido antes do envio: a rede nem é chamada.
    const before = await connect('INSTAGRAM');
    const purgedId = await newMedia();
    await purge(purgedId);
    const first = await publish([{ profile: before.profile }], { mediaAssetId: purgedId });
    expect(await waitForTarget(ctx, first.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: 'MEDIA_PURGED',
      errorMessage: message,
      attempts: 0,
    });
    expect(ctx.adapters.callsFor(before.profile.externalId)).toHaveLength(0);

    // 2) Removido com o envio em andamento: o erro do acesso à mídia encerra a entrega na primeira tentativa.
    const during = await connect('TIKTOK');
    const duringId = await newMedia();
    ctx.adapters.always(during.profile.externalId, async () => {
      await purge(duringId);
      throw new MediaPurgedError(duringId);
    });
    const second = await publish([{ profile: during.profile }], { mediaAssetId: duringId });
    expect(await waitForTarget(ctx, second.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: 'MEDIA_PURGED',
      errorMessage: message,
    });
    expect(ctx.adapters.callsFor(during.profile.externalId)).toHaveLength(1);

    // 3) O adaptador transformou a leitura interrompida em falha passageira: o banco desfaz a dúvida.
    const wrapped = await connect('YOUTUBE');
    const wrappedId = await newMedia();
    ctx.adapters.always(wrapped.profile.externalId, async () => {
      await purge(wrappedId);
      throw new ProviderError('TRANSIENT', 'A leitura do vídeo foi interrompida.', { code: 'STREAM_ERROR' });
    });
    const third = await publish([{ profile: wrapped.profile }], { mediaAssetId: wrappedId });
    expect(await waitForTarget(ctx, third.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: 'MEDIA_PURGED',
    });
    expect(ctx.adapters.callsFor(wrapped.profile.externalId)).toHaveLength(1);
    await waitForPublication(ctx, third.publication.id, 'FAILED');
  });

  it('conferências antes de chamar a rede: vídeo indisponível, texto ausente, opções inválidas e destino sem adaptador', async () => {
    const instagram = await connect('INSTAGRAM');
    const facebook = await connect('FACEBOOK');
    const youtube = await connect('YOUTUBE');
    const broken = await createPublishMedia(ctx, { workspaceId, uploadedById: userId, status: 'REJECTED' });
    ctx.adapters.disable('YOUTUBE_VIDEO');

    const noVideo = await publish([{ profile: instagram.profile }], { mediaAssetId: broken.id });
    const noText = await publish([{ profile: facebook.profile }], { withoutTextFor: ['FACEBOOK_REELS'] });
    // Opção com valor fora do schema: as opções efetivas não fecham.
    const badOptions = await publish([{ profile: instagram.profile }], {
      textOptions: { INSTAGRAM_REELS: { shareToFeed: 'sim' } as unknown as Record<string, unknown> },
    });
    const noAdapter = await publish([{ profile: youtube.profile, destination: 'YOUTUBE_VIDEO' }]);

    expect(await waitForTarget(ctx, noVideo.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: 'MEDIA_UNAVAILABLE',
      errorMessage:
        'O vídeo desta publicação não está mais disponível. Envie o vídeo de novo e crie outra publicação.',
    });
    expect(await waitForTarget(ctx, noText.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'CONTENT',
      errorCode: 'TEXT_MISSING',
      errorMessage: 'Esta publicação está sem o texto do Facebook. Crie a publicação de novo.',
    });
    const options = await waitForTarget(ctx, badOptions.targets[0]!.id, 'FAILED');
    expect(options).toMatchObject({ errorKind: 'CONTENT', errorCode: 'OPTIONS_INVALID' });
    expect(options.errorMessage).toMatch(/^As opções de publicação do Instagram[^:]* são inválidas/);
    expect(await waitForTarget(ctx, noAdapter.targets[0]!.id, 'FAILED')).toMatchObject({
      errorKind: 'UNKNOWN',
      errorCode: 'NOT_CONFIGURED',
      attempts: 0,
    });
    expect(ctx.adapters.calls).toHaveLength(0);
  });

  it('cancelada antes de sair não é publicada', async () => {
    const tiktok = await connect('TIKTOK');
    const instagram = await connect('INSTAGRAM');

    // Cancelada enquanto esperava o horário.
    const scheduled = await publish([{ profile: tiktok.profile, dueAt: new Date(Date.now() + 800) }]);
    await ctx.prisma.publicationTarget.update({
      where: { id: scheduled.targets[0]!.id },
      data: { status: 'CANCELED', finishedAt: new Date() },
    });
    // Cancelada já na fila: a mensagem chega, mas a entrega não está mais QUEUED.
    const queued = await publish([{ profile: instagram.profile, status: 'CANCELED', queuedAt: new Date() }]);
    await amqp.publish(PUBLISH_QUEUE_BY_NETWORK.INSTAGRAM, { targetId: queued.targets[0]!.id });

    await sleep(1_400);
    expect(ctx.adapters.calls).toHaveLength(0);
    expect((await readTarget(scheduled.targets[0]!.id)).status).toBe('CANCELED');
    expect((await readTarget(queued.targets[0]!.id)).status).toBe('CANCELED');
    expect(targetStatuses(scheduled.targets[0]!.id)).toEqual([]);
  });

  it('área de trabalho desativada: as entregas ficam paradas e voltam a andar quando ela é reativada', async () => {
    const paused = await createWorkspace(ctx, { active: false });
    const owner = await createUser(ctx, { workspace: paused });
    const tiktok = await createConnection(ctx, { workspaceId: paused.id, network: 'TIKTOK' });
    const instagram = await createConnection(ctx, { workspaceId: paused.id, network: 'INSTAGRAM' });
    const media = await createPublishMedia(ctx, { workspaceId: paused.id, uploadedById: owner.user.id });
    const fixture = await createPublishingFixture(ctx, {
      workspaceId: paused.id,
      createdById: owner.user.id,
      mediaAssetId: media.id,
      targets: [
        { profile: tiktok.profile },
        // Já estava na fila quando a área foi desativada: o consumidor não assume.
        {
          profile: instagram.profile,
          status: 'QUEUED',
          queuedAt: new Date(),
          dueAt: new Date(Date.now() - 1_000),
        },
      ],
    });
    const [scheduled, queued] = fixture.targets;
    await amqp.publish(PUBLISH_QUEUE_BY_NETWORK.INSTAGRAM, { targetId: queued!.id });

    await sleep(900);
    expect(ctx.adapters.calls).toHaveLength(0);
    expect((await readTarget(scheduled!.id)).status).toBe('SCHEDULED');
    expect((await readTarget(queued!.id)).status).toBe('QUEUED');
    expect(await worker.handle({ targetId: queued!.id })).toBe('ignored');

    await ctx.prisma.workspace.update({ where: { id: paused.id }, data: { active: true } });
    await waitForTarget(ctx, scheduled!.id, 'PUBLISHED');
    await waitForTarget(ctx, queued!.id, 'PUBLISHED');
    await waitForPublication(ctx, fixture.publication.id, 'PUBLISHED');
  });

  it('o motivo do erro nunca leva token, URL assinada nem corpo cru da rede, e tem tamanho limitado', async () => {
    const tiktok = await connect('TIKTOK');
    const key = tiktok.profile.externalId;
    const token = tiktok.tokens.accessToken;
    ctx.adapters.script(
      key,
      new ProviderError(
        'CONTENT',
        `O TikTok recusou o vídeo enviado com ${token} para ` +
          'https://upload.rede.test/v/abc.mp4?X-Amz-Signature=0123456789abcdef&upload_token=tk-999 ' +
          `${'detalhe '.repeat(60)} {"error":{"code":"invalid_params","log_id":"20261202"}}`,
      ),
    );
    const { targets } = await publish([{ profile: tiktok.profile }]);

    const failed = await waitForTarget(ctx, targets[0]!.id, 'FAILED');
    const message = failed.errorMessage ?? '';
    expect(message).toMatch(
      /^O TikTok recusou o vídeo enviado com \[omitido\] para https:\/\/upload\.rede\.test\/v\/abc\.mp4 detalhe/,
    );
    expect(message.length).toBeLessThanOrEqual(300);
    for (const secret of [token, 'X-Amz-Signature', 'tk-999', 'log_id'])
      expect(message).not.toContain(secret);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: AUDIT_TARGET_FAILED, entityId: targets[0]!.id },
    });
    expect(JSON.stringify(audit.meta)).not.toContain(token);
  });

  it('nenhum cenário de falha tratada mandou mensagem para a fila morta', async () => {
    for (const queue of PUBLISH_QUEUES) {
      await until(async () => (await inspectQueue(ctx.config.env.AMQP_PREFIX, queue)).ready === 0, 10_000);
      const snapshot = await inspectQueue(ctx.config.env.AMQP_PREFIX, queue);
      expect(snapshot.dead, `fila morta de ${queue}`).toBe(0);
      expect(snapshot.consumers).toBe(1);
    }
    expect(worker.inFlightCount).toBe(0);
  });
});
