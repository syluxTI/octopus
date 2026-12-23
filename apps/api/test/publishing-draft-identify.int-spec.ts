/**
 * IDENTIFICAÇÃO DO POST DO RASCUNHO DO TIKTOK e LINK DO FACEBOOK (decisões de 22/12/2026) — AppModule real,
 * PostgreSQL, Redis e RabbitMQ de verdade; as redes são falsas e nenhum teste fala com a internet.
 *
 *   a) consulta de situação  já coberta em metrics-collect.int-spec.ts (acompanhamento do rascunho);
 *   b) webhook               POST /api/v1/webhooks/tiktok, com a assinatura `TikTok-Signature`;
 *   c) lista de vídeos       reserva, quando a rede diz "concluído" sem dar o id do post.
 */
import type { Destination, Network } from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { MetricsCollectorService } from '../src/modules/metrics/metrics-collector.service.js';
import { MetricsTuning } from '../src/modules/metrics/metrics.tuning.js';
import { signTikTokPayload } from '../src/modules/webhooks/tiktok-signature.js';
import {
  AUDIT_TARGET_POST_UNAVAILABLE,
  AUDIT_TIKTOK_AUTHORIZATION_REMOVED,
} from '../src/modules/webhooks/tiktok-webhook.service.js';
import type { PostMetricsInput } from '../src/providers/metrics/metrics-common.js';
import {
  type MetricsAdapter,
  MetricsAdapters,
  OAuthProviders,
  ProviderError,
  type PublishAdapter,
  PublishAdapters,
} from '../src/providers/provider.types.js';
import type {
  DraftInspection,
  DraftPostCandidate,
  DraftTracker,
} from '../src/providers/publish/draft-tracking.js';
import {
  anonymous,
  captureRealtime,
  createConnection,
  createPublishingFixture,
  createTestApp,
  createUser,
  FakeOAuthProviders,
  type TestApp,
} from './helpers/index.js';
import {
  createDraftTarget,
  createPublishedTarget,
  FakeMetricsAdapters,
  FAST_METRICS_TUNING,
} from './helpers/metrics.js';

const CLIENT_KEY = 'chave-do-aplicativo-tiktok';
const CLIENT_SECRET = 'segredo-do-aplicativo-tiktok-0123456789';
const MINUTE = 60;
const START = new Date('2026-12-22T15:00:00.000Z');
/** Maior que 2^53: `JSON.parse` arredondaria. */
const POST_ID = '7412345678901234567';
const after = (base: Date, seconds: number): Date => new Date(base.getTime() + seconds * 1000);

/** Registro de publicação em que só o TikTok existe, com as capacidades de acompanhamento do rascunho. */
class FakeTrackerAdapters extends PublishAdapters {
  inspections = new Map<string, DraftInspection | Error>();
  /** Lista de vídeos por conta (identificador do perfil na rede). */
  lists = new Map<string, DraftPostCandidate[] | Error>();
  links = new Map<string, string | null>();
  listCalls: string[] = [];
  linkCalls: string[] = [];

  private readonly tiktok: PublishAdapter & DraftTracker = {
    network: 'TIKTOK',
    destinations: ['TIKTOK_VIDEO'],
    publish: () => Promise.reject(new Error('este adaptador falso não publica')),
    inspectDraft: ({ externalId }) => {
      const reply = this.inspections.get(externalId) ?? { status: 'draft', completed: false };
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    },
    listRecentPosts: ({ credentials }) => {
      this.listCalls.push(credentials.profileExternalId);
      const reply = this.lists.get(credentials.profileExternalId) ?? [];
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    },
    fetchPostLink: ({ postId }) => {
      this.linkCalls.push(postId);
      return Promise.resolve(this.links.get(postId) ?? null);
    },
  };

  get(destination: Destination): PublishAdapter {
    if (destination === 'TIKTOK_VIDEO') return this.tiktok;
    throw new ProviderError('UNKNOWN', 'Destino não configurado neste servidor de teste.', {
      code: 'NOT_CONFIGURED',
    });
  }

  reset(): void {
    this.inspections.clear();
    this.lists.clear();
    this.links.clear();
    this.listCalls = [];
    this.linkCalls = [];
  }
}

/** Métricas falsas em que o Facebook também sabe devolver o link do post (como o adaptador real). */
class LinkingMetricsAdapters extends FakeMetricsAdapters {
  permalinks: (string | null | Error)[] = [];
  permalinkCalls: PostMetricsInput[] = [];

  override get(network: Network): MetricsAdapter {
    const adapter = super.get(network);
    if (network !== 'FACEBOOK') return adapter;
    return Object.assign(adapter, {
      fetchPostPermalink: (input: PostMetricsInput): Promise<string | null> => {
        this.permalinkCalls.push(input);
        const reply = this.permalinks.shift() ?? null;
        return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
      },
    });
  }
}

let ctx: TestApp;
let collector: MetricsCollectorService;
const publish = new FakeTrackerAdapters();
const metrics = new LinkingMetricsAdapters();
const oauth = new FakeOAuthProviders();
let now = START;
const tuning = Object.assign(new MetricsTuning(), FAST_METRICS_TUNING, { now: () => new Date(now) });

beforeAll(async () => {
  ctx = await createTestApp(
    {
      PROCESS_ROLE: 'all',
      METRICS_ENABLED: 'true',
      DATABASE_POOL_MAX: '10',
      TIKTOK_CLIENT_KEY: CLIENT_KEY,
      TIKTOK_CLIENT_SECRET: CLIENT_SECRET,
    },
    {
      configure: (builder) =>
        builder
          .overrideProvider(MetricsAdapters)
          .useValue(metrics)
          .overrideProvider(OAuthProviders)
          .useValue(oauth)
          .overrideProvider(MetricsTuning)
          .useValue(tuning)
          .overrideProvider(PublishAdapters)
          .useValue(publish),
    },
  );
  collector = ctx.app.get(MetricsCollectorService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(() => {
  publish.reset();
  metrics.reset();
  metrics.permalinks = [];
  metrics.permalinkCalls = [];
  oauth.reset();
  now = START;
});

const reload = (targetId: string) =>
  ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: targetId } });
const collect = (targetId: string) => collector.handle({ kind: 'target', id: targetId });

/** Área + conta do TikTok + um rascunho entregue há `ageSeconds`. */
async function draftScenario(ageSeconds = 30 * MINUTE) {
  const { user, workspaceId } = await createUser(ctx);
  const connection = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
  const sentAt = after(now, -ageSeconds);
  const target = await createDraftTarget(ctx, {
    workspaceId,
    createdById: user.id,
    profile: connection.profile,
    sentAt,
  });
  return { workspaceId, userId: user.id, connection, profile: connection.profile, target, sentAt };
}

/** Corpo de um aviso como o TikTok envia: `content` é um TEXTO JSON dentro do JSON. */
function eventBody(
  event: string,
  content: string,
  extra: { openId?: string; clientKey?: string; createTime?: number } = {},
): string {
  return JSON.stringify({
    client_key: extra.clientKey ?? CLIENT_KEY,
    event,
    create_time: extra.createTime ?? Math.floor(Date.now() / 1000),
    ...(extra.openId ? { user_openid: extra.openId } : {}),
    content,
  });
}

function send(
  body: string,
  options: { secret?: string; timestamp?: number; signature?: string | null } = {},
) {
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signature =
    options.signature === undefined
      ? `t=${timestamp},s=${signTikTokPayload(options.secret ?? CLIENT_SECRET, timestamp, body)}`
      : options.signature;
  const request = anonymous(ctx).post('/webhooks/tiktok').set('Content-Type', 'application/json');
  return (signature === null ? request : request.set('TikTok-Signature', signature)).send(body);
}

describe('webhook do TikTok — assinatura', () => {
  it('sem assinatura, assinatura errada, malformada ou velha demais: 401 e nada muda', async () => {
    const { target, profile } = await draftScenario();
    const body = eventBody(
      'post.publish.publicly_available',
      `{"publish_id":"${target.externalId}","post_id":${POST_ID},"publish_type":"INBOX_SHARE"}`,
      { openId: profile.externalId },
    );
    const old = Math.floor(Date.now() / 1000) - 74 * 60 * 60;
    const future = Math.floor(Date.now() / 1000) + 10 * MINUTE;
    const attempts = [
      send(body, { signature: null }),
      send(body, { secret: 'outro-segredo' }),
      send(body, { signature: 't=abc,s=xyz' }),
      send(body, { signature: `s=${signTikTokPayload(CLIENT_SECRET, 1, body)}` }),
      send(body, { timestamp: old }),
      send(body, { timestamp: future }),
      // Assinatura válida para OUTRO corpo.
      send(body, {
        signature: `t=${future - 10 * MINUTE},s=${signTikTokPayload(CLIENT_SECRET, future - 10 * MINUTE, `${body} `)}`,
      }),
    ];
    for (const attempt of attempts) {
      const response = await attempt;
      expect(response.status).toBe(401);
      expect(JSON.stringify(response.body)).not.toContain(CLIENT_SECRET);
    }
    expect(await reload(target.id)).toMatchObject({ status: 'DRAFT_SENT', externalId: target.externalId });
  });

  it('a assinatura vale para os bytes recebidos (espaços e ordem das chaves como vieram)', async () => {
    const { target, profile } = await draftScenario();
    const body =
      `{ "event" : "post.publish.publicly_available",\n  "user_openid":"${profile.externalId}",` +
      `"create_time":1796223600,   "client_key":"${CLIENT_KEY}",` +
      `"content":"{\\"publish_id\\":\\"${target.externalId}\\", \\"post_id\\": ${POST_ID}}" }`;
    const response = await send(body);
    expect(response.status).toBe(200);
    expect(await reload(target.id)).toMatchObject({ status: 'PUBLISHED', externalId: POST_ID });
  });

  it('rota pública: sem sessão nem CSRF; desligada por TIKTOK_WEBHOOK_ENABLED responde 404', async () => {
    const env = ctx.config.env as { TIKTOK_WEBHOOK_ENABLED: boolean };
    env.TIKTOK_WEBHOOK_ENABLED = false;
    try {
      const response = await send(eventBody('post.publish.inbox_delivered', '{"publish_id":"x"}'));
      expect(response.status).toBe(404);
    } finally {
      env.TIKTOK_WEBHOOK_ENABLED = true;
    }
    const response = await send(eventBody('post.publish.inbox_delivered', '{"publish_id":"x"}'));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
  });
});

describe('webhook do TikTok — eventos', () => {
  it('post.publish.publicly_available: a entrega vira PUBLISHED com id exato, link e métricas; repetição não duplica', async () => {
    const { target, profile, workspaceId } = await draftScenario();
    const link = `https://www.tiktok.com/@conta/video/${POST_ID}`;
    publish.links.set(POST_ID, link);
    const realtime = await captureRealtime(ctx);
    try {
      const body = eventBody(
        'post.publish.publicly_available',
        `{"publish_id":"${target.externalId}","post_id":${POST_ID},"publish_type":"INBOX_SHARE"}`,
        { openId: profile.externalId },
      );
      const before = Date.now();
      expect((await send(body)).status).toBe(200);

      const row = await reload(target.id);
      expect(row).toMatchObject({
        status: 'PUBLISHED',
        externalId: POST_ID,
        permalink: link,
        finishedAt: target.finishedAt,
        errorKind: null,
        errorCode: null,
      });
      expect(row.publishedAt!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
      // Métricas habilitadas: primeira coleta em 10 minutos.
      expect(row.nextMetricsAt!.getTime() - row.publishedAt!.getTime()).toBe(10 * MINUTE * 1000);
      expect(publish.linkCalls).toEqual([POST_ID]);
      expect(
        await ctx.prisma.publication.findUniqueOrThrow({ where: { id: target.publicationId } }),
      ).toMatchObject({ status: 'PUBLISHED', targetsPublished: 1 });
      await realtime.waitFor(
        (event) => event.type === 'target.updated' && event.targetId === target.id && event.status === 'PUBLISHED',
      );
      const audit = await ctx.prisma.auditLog.findMany({
        where: { workspaceId, action: 'publication.target_published', entityId: target.id },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.meta).toMatchObject({
        fromDraft: true,
        identifiedBy: 'webhook',
        draftId: target.externalId,
        externalId: POST_ID,
      });

      // O TikTok entrega "pelo menos uma vez": o mesmo aviso de novo, e outro aviso do mesmo envio (2º post).
      expect((await send(body)).status).toBe(200);
      const second = eventBody(
        'post.publish.publicly_available',
        `{"publish_id":"${target.externalId}","post_id":7499999999999999999,"publish_type":"INBOX_SHARE"}`,
        { openId: profile.externalId },
      );
      expect((await send(second)).status).toBe(200);
      expect(await reload(target.id)).toMatchObject({ externalId: POST_ID, permalink: link });
      expect(
        await ctx.prisma.auditLog.count({
          where: { workspaceId, action: 'publication.target_published', entityId: target.id },
        }),
      ).toBe(1);
      expect(publish.linkCalls).toEqual([POST_ID]);
    } finally {
      realtime.stop();
    }
  });

  it('sem o link pela API, monta o endereço público com o nome de usuário do perfil', async () => {
    const { target, profile } = await draftScenario();
    const body = eventBody(
      'post.publish.publicly_available',
      `{"publish_id":"${target.externalId}","post_id":${POST_ID}}`,
    );
    expect((await send(body)).status).toBe(200);
    expect(await reload(target.id)).toMatchObject({
      status: 'PUBLISHED',
      externalId: POST_ID,
      permalink: `https://www.tiktok.com/@${profile.username}/video/${POST_ID}`,
    });
  });

  it('aviso de outro aplicativo, de outra conta ou de envio desconhecido: 200 e nada muda', async () => {
    const { target, profile } = await draftScenario();
    const content = `{"publish_id":"${target.externalId}","post_id":${POST_ID}}`;
    const bodies = [
      eventBody('post.publish.publicly_available', content, {
        openId: profile.externalId,
        clientKey: 'outro-aplicativo',
      }),
      eventBody('post.publish.publicly_available', content, { openId: 'outra-conta' }),
      eventBody('post.publish.publicly_available', `{"publish_id":"v_desconhecido","post_id":${POST_ID}}`),
      eventBody('video.publish.completed', '{"share_id":"video.1.x"}', { openId: profile.externalId }),
      'isto não é JSON',
    ];
    for (const body of bodies) expect((await send(body)).status).toBe(200);
    expect(await reload(target.id)).toMatchObject({ status: 'DRAFT_SENT', externalId: target.externalId });
  });

  it('aviso que chega antes de o worker gravar o rascunho: 503 para o TikTok reenviar', async () => {
    const { user, workspaceId } = await createUser(ctx);
    const connection = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
    const publishId = 'v_inbox_file~v2.em-andamento';
    const { targets } = await createPublishingFixture(ctx, {
      workspaceId,
      createdById: user.id,
      targets: [
        {
          profile: connection.profile,
          destination: 'TIKTOK_VIDEO',
          status: 'PUBLISHING',
          dueAt: after(new Date(), 10 * MINUTE),
          platformState: { adapter: 'tiktok-video', step: 'processing', publishId },
        },
      ],
    });
    const body = eventBody('post.publish.publicly_available', `{"publish_id":"${publishId}","post_id":${POST_ID}}`);
    expect((await send(body)).status).toBe(503);
    expect(await reload(targets[0]!.id)).toMatchObject({ status: 'PUBLISHING', externalId: null });

    // Depois que o worker grava DRAFT_SENT, o reenvio do MESMO aviso é tratado (não ficou marcado como visto).
    await ctx.prisma.publicationTarget.update({
      where: { id: targets[0]!.id },
      data: { status: 'DRAFT_SENT', externalId: publishId, finishedAt: new Date() },
    });
    expect((await send(body)).status).toBe(200);
    expect(await reload(targets[0]!.id)).toMatchObject({ status: 'PUBLISHED', externalId: POST_ID });
  });

  it('post.publish.failed: a entrega continua em rascunho, com o motivo e sem acompanhamento', async () => {
    const { target } = await draftScenario();
    const body = eventBody(
      'post.publish.failed',
      `{"publish_id":"${target.externalId}","reason":"publish_cancelled","publish_type":"INBOX_SHARE"}`,
    );
    expect((await send(body)).status).toBe(200);
    const row = await reload(target.id);
    expect(row).toMatchObject({
      status: 'DRAFT_SENT',
      nextMetricsAt: null,
      errorKind: null,
      errorCode: 'publish_cancelled',
    });
    expect(row.errorMessage).toContain('O TikTok informou que o rascunho não foi publicado');
  });

  it('authorization.removed: a conexão da conta fica expirada, pedindo reconexão', async () => {
    const { connection, profile, workspaceId } = await draftScenario();
    const body = eventBody('authorization.removed', '{"reason": 1 }', { openId: profile.externalId });
    expect((await send(body)).status).toBe(200);
    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({ where: { id: connection.account.id } });
    expect(account.status).toBe('EXPIRED');
    expect(account.statusReason).toContain('desconectou o aplicativo');
    expect(
      await ctx.prisma.auditLog.count({
        where: { workspaceId, action: AUDIT_TIKTOK_AUTHORIZATION_REMOVED, entityId: profile.id },
      }),
    ).toBe(1);
    // Conta que o Octopus não conhece: ignorado.
    expect(
      (await send(eventBody('authorization.removed', '{"reason":2}', { openId: 'conta-desconhecida' }))).status,
    ).toBe(200);
  });

  it('post.publish.no_longer_publicaly_available: registra e adianta a coleta, sem mudar a situação', async () => {
    const { user, workspaceId } = await createUser(ctx);
    const connection = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
    const published = await createPublishedTarget(ctx, {
      workspaceId,
      createdById: user.id,
      profile: connection.profile,
      publishedAt: after(new Date(), -60 * MINUTE),
      externalId: '7400000000000000123',
      nextMetricsAt: after(new Date(), 60 * MINUTE),
    });
    const body = eventBody(
      'post.publish.no_longer_publicaly_available',
      '{"publish_id":"v_inbox_file~v2.antigo","post_id":7400000000000000123}',
      { openId: connection.profile.externalId },
    );
    const before = Date.now();
    expect((await send(body)).status).toBe(200);
    const row = await reload(published.id);
    expect(row.status).toBe('PUBLISHED');
    expect(row.nextMetricsAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(row.nextMetricsAt!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(
      await ctx.prisma.auditLog.count({
        where: { workspaceId, action: AUDIT_TARGET_POST_UNAVAILABLE, entityId: published.id },
      }),
    ).toBe(1);
  });

  it('post.publish.complete: adianta o acompanhamento, que identifica o post pela lista de vídeos', async () => {
    const { target, profile, sentAt, workspaceId } = await draftScenario();
    await ctx.prisma.publicationTarget.update({
      where: { id: target.id },
      data: { nextMetricsAt: after(new Date(), 6 * 60 * MINUTE) },
    });
    const body = eventBody(
      'post.publish.complete',
      `{"publish_id":"${target.externalId}","publish_type":"INBOX_SHARE"}`,
      { openId: profile.externalId },
    );
    expect((await send(body)).status).toBe(200);
    const scheduled = await reload(target.id);
    expect(scheduled.status).toBe('DRAFT_SENT');
    expect(scheduled.nextMetricsAt!.getTime()).toBeLessThanOrEqual(Date.now());

    // O acompanhamento: a rede diz "concluído", sem id; a lista tem um único vídeo novo, com a duração do envio.
    const postedAt = after(sentAt, 12 * MINUTE);
    const link = `https://www.tiktok.com/@conta/video/${POST_ID}`;
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, [
      { id: POST_ID, createdAt: postedAt, permalink: link, durationSeconds: 30 },
      // Postado antes do envio do rascunho: não conta.
      { id: '7300000000000000001', createdAt: after(sentAt, -5 * MINUTE), permalink: null, durationSeconds: 30 },
    ]);
    expect(await collect(target.id)).toBe('promoted');
    const row = await reload(target.id);
    expect(row).toMatchObject({ status: 'PUBLISHED', externalId: POST_ID, permalink: link });
    // A data do post é a que a rede informou.
    expect(row.publishedAt).toEqual(postedAt);
    expect(row.nextMetricsAt).toEqual(after(now, 10 * MINUTE));
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { workspaceId, action: 'publication.target_published', entityId: target.id },
    });
    expect(audit.meta).toMatchObject({ identifiedBy: 'video_list', externalId: POST_ID });
  });
});

describe('reserva pela lista de vídeos da conta (casamento conservador)', () => {
  const candidate = (sentAt: Date, extra: Partial<DraftPostCandidate> = {}): DraftPostCandidate => ({
    id: POST_ID,
    createdAt: after(sentAt, 12 * MINUTE),
    permalink: null,
    durationSeconds: null,
    ...extra,
  });

  it('só consulta a lista quando a rede informa que o post foi concluído', async () => {
    const { target, profile, sentAt } = await draftScenario();
    publish.lists.set(profile.externalId, [candidate(sentAt)]);
    expect(await collect(target.id)).toBe('draft');
    expect(publish.listCalls).toEqual([]);
    expect((await reload(target.id)).status).toBe('DRAFT_SENT');
  });

  it('dois vídeos novos na conta: ambíguo, não casa', async () => {
    const { target, profile, sentAt } = await draftScenario();
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, [
      candidate(sentAt),
      candidate(sentAt, { id: '7412345678901234999', createdAt: after(sentAt, 15 * MINUTE) }),
    ]);
    expect(await collect(target.id)).toBe('draft');
    const row = await reload(target.id);
    expect(row).toMatchObject({ status: 'DRAFT_SENT', externalId: target.externalId });
    // Segue acompanhando pela cadência.
    expect(row.nextMetricsAt).not.toBeNull();
  });

  it('dois rascunhos pendentes da mesma conta: ambíguo, não casa nenhum', async () => {
    const { target, profile, sentAt, workspaceId, userId } = await draftScenario();
    const other = await createDraftTarget(ctx, {
      workspaceId,
      createdById: userId,
      profile,
      sentAt: after(sentAt, 2 * MINUTE),
    });
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.inspections.set(other.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, [candidate(sentAt)]);
    expect(await collect(target.id)).toBe('draft');
    expect(await collect(other.id)).toBe('draft');
    expect((await reload(target.id)).status).toBe('DRAFT_SENT');
    expect((await reload(other.id)).status).toBe('DRAFT_SENT');
  });

  it('vídeo que já pertence a outra entrega da conta não é usado de novo', async () => {
    const { target, profile, sentAt, workspaceId, userId } = await draftScenario();
    await createPublishedTarget(ctx, {
      workspaceId,
      createdById: userId,
      profile,
      publishedAt: after(sentAt, 12 * MINUTE),
      externalId: POST_ID,
      nextMetricsAt: null,
    });
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, [candidate(sentAt)]);
    expect(await collect(target.id)).toBe('draft');
    expect((await reload(target.id)).status).toBe('DRAFT_SENT');
  });

  it('duração diferente da do vídeo enviado: não casa (post manual no meio do caminho)', async () => {
    const { target, profile, sentAt } = await draftScenario();
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, [candidate(sentAt, { durationSeconds: 75 })]);
    expect(await collect(target.id)).toBe('draft');
    expect((await reload(target.id)).status).toBe('DRAFT_SENT');
  });

  it('lista recusada (sem o escopo) ou fora do ar: segue rascunho, sem erro', async () => {
    const { target, profile } = await draftScenario();
    publish.inspections.set(target.externalId, { status: 'draft', completed: true });
    publish.lists.set(profile.externalId, new ProviderError('PERMISSION', 'Sem o escopo video.list'));
    expect(await collect(target.id)).toBe('draft');
    const row = await reload(target.id);
    expect(row.status).toBe('DRAFT_SENT');
    expect(row.nextMetricsAt).not.toBeNull();
    const account = await ctx.prisma.profile.findUniqueOrThrow({ where: { id: profile.id } });
    expect(account.status).toBe('ACTIVE');
  });
});

describe('link do post do Facebook na coleta seguinte', () => {
  async function facebookPost(extra: { permalink?: string | null; platformState?: Record<string, unknown> }) {
    const { user, workspaceId } = await createUser(ctx);
    const connection = await createConnection(ctx, { workspaceId, network: 'FACEBOOK' });
    const target = await createPublishedTarget(ctx, {
      workspaceId,
      createdById: user.id,
      profile: connection.profile,
      publishedAt: after(now, -10 * MINUTE),
    });
    await ctx.prisma.publicationTarget.update({
      where: { id: target.id },
      data: {
        permalink: extra.permalink ?? null,
        ...(extra.platformState ? { platformState: extra.platformState as Prisma.InputJsonObject } : {}),
      },
    });
    return { target, connection };
  }

  it('entrega publicada sem link ganha o link e continua medindo; o formato vai para o adaptador', async () => {
    const { target } = await facebookPost({
      platformState: { adapter: 'facebook-reels', step: 'processing', format: 'video', videoId: '1' },
    });
    const link = `https://www.facebook.com/pagina/videos/${target.externalId}/`;
    metrics.permalinks = [link];
    metrics.post(target.externalId, (input) => {
      expect(input.format).toBe('video');
      return { views: 12 };
    });
    expect(await collect(target.id)).toBe('collected');
    expect(await reload(target.id)).toMatchObject({ status: 'PUBLISHED', permalink: link, views: 12 });
    expect(metrics.permalinkCalls).toHaveLength(1);
    expect(metrics.permalinkCalls[0]).toMatchObject({ externalId: target.externalId, format: 'video' });

    // Com o link gravado, não busca de novo.
    now = after(now, 60 * MINUTE);
    expect(await collect(target.id)).toBe('collected');
    expect(metrics.permalinkCalls).toHaveLength(1);
  });

  it('se o link não vier desta vez, a coleta seguinte tenta de novo; a falha não atrapalha os números', async () => {
    const { target } = await facebookPost({});
    const link = `https://www.facebook.com/reel/${target.externalId}`;
    metrics.permalinks = [new Error('rede fora do ar'), link];
    metrics.postAlways(target.externalId, { views: 5 });
    expect(await collect(target.id)).toBe('collected');
    expect(await reload(target.id)).toMatchObject({ permalink: null, views: 5 });
    now = after(now, 60 * MINUTE);
    expect(await collect(target.id)).toBe('collected');
    expect(await reload(target.id)).toMatchObject({ permalink: link });
    // Sem `format` no estado gravado: é um Reel.
    expect(metrics.permalinkCalls[1]).toMatchObject({ format: 'reel' });
  });

  it('link já gravado nunca é trocado', async () => {
    const { target } = await facebookPost({ permalink: 'https://www.facebook.com/reel/ja-gravado' });
    metrics.permalinks = ['https://www.facebook.com/reel/outro'];
    expect(await collect(target.id)).toBe('collected');
    expect((await reload(target.id)).permalink).toBe('https://www.facebook.com/reel/ja-gravado');
    expect(metrics.permalinkCalls).toHaveLength(0);
  });
});
