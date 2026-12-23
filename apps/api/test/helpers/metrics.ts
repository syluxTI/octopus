/**
 * MÉTRICAS NOS TESTES — adaptadores de métricas falsos (roteirizáveis), relógio controlado e fábricas de entregas
 * publicadas e de linhas diárias. Nenhuma chamada sai para a internet. Importe direto deste arquivo
 * (`./helpers/metrics.js`).
 *
 * 1) APP COM A COLETA LIGADA (consumidor de `metricas.coletar` com RabbitMQ e Redis reais), as redes falsas e o
 *    relógio da coleta nas mãos do teste:
 *
 *      let ctx: MetricsTestApp;
 *      beforeAll(async () => { ctx = await createMetricsTestApp(); });
 *      afterAll(async () => { await ctx.close(); });
 *      beforeEach(() => { ctx.adapters.reset(); ctx.oauth.reset(); ctx.clock.set(INICIO); });
 *
 *    O agendador fica registrado, mas com intervalo longo: o teste decide quando passar
 *    (`await ctx.dispatcher.dispatchDue()`) ou entrega a mensagem direto ao consumidor
 *    (`await ctx.collector.handle({ kind: 'target', id })`). `ctx.clock.advance(segundos)` muda o "agora" da
 *    coleta (dia de Brasília da medição, idade do post, vencimentos).
 *
 * 2) ROTEIRO DAS REDES — por post (o `externalId` da entrega) e por perfil (identificador do perfil na rede).
 *    Sem roteiro: o post devolve tudo zerado e o perfil devolve `followers: null`.
 *
 *      ctx.adapters.post(target.externalId, { views: 100, likes: 7 }, new ProviderError('TRANSIENT', 'Fora do ar'));
 *      ctx.adapters.postAlways(target.externalId, { views: 500 });          // quando o roteiro acabar
 *      ctx.adapters.followers(connection.profile.externalId, 1500, 1530);  // uma resposta por chamada
 *      ctx.adapters.postCallsFor(target.externalId)                         // chamadas recebidas
 *
 *    O que o roteiro não citar em `{ views: 100 }` sai `null` ("a rede não forneceu").
 *
 *    Rascunhos do TikTok (DRAFT_SENT, D15): `ctx.drafts` responde ao acompanhamento (`checkDraft`), por publish_id.
 *    Sem roteiro: `{ status: 'draft' }`.
 *
 *      ctx.drafts.script(target.externalId, { status: 'published', externalId: '7412...', permalink: null });
 *      ctx.drafts.script(target.externalId, new ProviderError('PERMISSION', 'Sem escopo'));
 *      ctx.drafts.calls                                                     // publish_ids consultados
 *
 * 3) DADOS DIRETO NO BANCO:
 *
 *      const target = await createPublishedTarget(ctx, { workspaceId, createdById, profile, publishedAt });
 *      await addTargetDay(ctx, target, '2026-11-10', { views: 100, likes: 5 });   // GANHOS daquele dia
 *      await addProfileDay(ctx, profile, '2026-11-10', { followers: 1500, gained: 20 });
 */
import { randomUUID } from 'node:crypto';
import type { Destination, Network } from '@octopus/shared';
import type {
  Profile,
  ProfileMetricDaily,
  PublicationTarget,
  TargetMetricDaily,
} from '../../src/generated/prisma/client.js';
import { CacheService } from '../../src/infra/redis/cache.service.js';
import { invalidateDashboardCache } from '../../src/modules/dashboard/dashboard-cache.js';
import { MetricsCollectorService } from '../../src/modules/metrics/metrics-collector.service.js';
import { MetricsDispatcherService } from '../../src/modules/metrics/metrics-dispatcher.service.js';
import { MetricsNotifierService } from '../../src/modules/metrics/metrics-notifier.service.js';
import { MetricsTuning } from '../../src/modules/metrics/metrics.tuning.js';
import { POST_METRIC_KEYS, type PostMetricKey } from '../../src/providers/metrics/metrics-catalog.js';
import type { PostMetricsInput } from '../../src/providers/metrics/metrics-common.js';
import {
  type DraftCheck,
  type MetricsAdapter,
  MetricsAdapters,
  OAuthProviders,
  type PostMetrics,
  type ProfileCredentials,
  ProviderError,
  type PublishAdapter,
  PublishAdapters,
} from '../../src/providers/provider.types.js';
import { createTestApp, type EnvOverrides, type TestApp } from './app.js';
import { FakeOAuthProviders } from './connections.js';
import { createPublishingFixture, DEFAULT_DESTINATION } from './publishing.js';

// ── Adaptadores falsos ──────────────────────────────────────────────────────

/** Números de um post; o que faltar sai `null`. */
export function postMetrics(values: Partial<PostMetrics> = {}): PostMetrics {
  return { views: null, likes: null, comments: null, shares: null, saves: null, ...values };
}

/** O que uma consulta de post faz: devolve números, lança um erro ou roda uma função. */
export type PostMetricsStep =
  | Partial<PostMetrics>
  | Error
  | ((input: PostMetricsInput) => Partial<PostMetrics> | Promise<Partial<PostMetrics>>);

/** O que uma consulta de perfil faz: devolve o total de seguidores (null = a rede não informou) ou lança. */
export type FollowersStep = number | null | Error | (() => number | null | Promise<number | null>);

export interface PostMetricsCall {
  network: Network;
  destination: Destination;
  externalId: string;
  publishedAt: Date | null;
  profileExternalId: string;
  accessToken: string;
}

export interface ProfileMetricsCall {
  network: Network;
  profileExternalId: string;
  accessToken: string;
}

/**
 * Registro falso dos adaptadores de métricas (as quatro redes). O teste define o que cada consulta devolve ou
 * lança e inspeciona as chamadas recebidas. `reset()` apaga roteiros, chamadas e redes desligadas.
 */
export class FakeMetricsAdapters extends MetricsAdapters {
  postCalls: PostMetricsCall[] = [];
  profileCalls: ProfileMetricsCall[] = [];
  private postScripts = new Map<string, PostMetricsStep[]>();
  private postFallbacks = new Map<string, PostMetricsStep>();
  private followerScripts = new Map<string, FollowersStep[]>();
  private followerFallbacks = new Map<string, FollowersStep>();
  private disabled = new Set<Network>();

  /** Enfileira respostas para as próximas consultas daquele post, uma por chamada. */
  post(externalId: string, ...steps: PostMetricsStep[]): this {
    this.postScripts.set(externalId, [...(this.postScripts.get(externalId) ?? []), ...steps]);
    return this;
  }

  /** Resposta de toda consulta daquele post quando não há mais nada enfileirado. */
  postAlways(externalId: string, step: PostMetricsStep): this {
    this.postFallbacks.set(externalId, step);
    return this;
  }

  /** Enfileira respostas para as próximas consultas daquele perfil (identificador na rede). */
  followers(profileExternalId: string, ...steps: FollowersStep[]): this {
    this.followerScripts.set(profileExternalId, [
      ...(this.followerScripts.get(profileExternalId) ?? []),
      ...steps,
    ]);
    return this;
  }

  followersAlways(profileExternalId: string, step: FollowersStep): this {
    this.followerFallbacks.set(profileExternalId, step);
    return this;
  }

  reset(): void {
    this.postCalls = [];
    this.profileCalls = [];
    this.postScripts = new Map();
    this.postFallbacks = new Map();
    this.followerScripts = new Map();
    this.followerFallbacks = new Map();
    this.disabled = new Set();
  }

  /** A rede passa a se comportar como "sem adaptador neste servidor" (`get` lança UNKNOWN/NOT_CONFIGURED). */
  disable(network: Network): void {
    this.disabled.add(network);
  }

  postCallsFor(externalId: string): PostMetricsCall[] {
    return this.postCalls.filter((call) => call.externalId === externalId);
  }

  profileCallsFor(profileExternalId: string): ProfileMetricsCall[] {
    return this.profileCalls.filter((call) => call.profileExternalId === profileExternalId);
  }

  get(network: Network): MetricsAdapter {
    if (this.disabled.has(network)) {
      throw new ProviderError(
        'UNKNOWN',
        'A coleta de métricas desta rede não está configurada neste servidor.',
        {
          code: 'NOT_CONFIGURED',
        },
      );
    }
    return {
      network,
      fetchPostMetrics: (input: PostMetricsInput) => this.fetchPost(network, input),
      fetchProfileMetrics: (input) => this.fetchProfile(network, input.credentials),
    };
  }

  private async fetchPost(network: Network, input: PostMetricsInput): Promise<PostMetrics> {
    this.postCalls.push({
      network,
      destination: input.destination,
      externalId: input.externalId,
      publishedAt: input.publishedAt ?? null,
      profileExternalId: input.credentials.profileExternalId,
      accessToken: input.credentials.accessToken,
    });
    const step =
      this.postScripts.get(input.externalId)?.shift() ??
      this.postFallbacks.get(input.externalId) ??
      ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0 } satisfies PostMetrics);
    if (step instanceof Error) throw step;
    return postMetrics(typeof step === 'function' ? await step(input) : step);
  }

  private async fetchProfile(
    network: Network,
    credentials: ProfileCredentials,
  ): Promise<{ followers: number | null }> {
    this.profileCalls.push({
      network,
      profileExternalId: credentials.profileExternalId,
      accessToken: credentials.accessToken,
    });
    const scripted = this.followerScripts.get(credentials.profileExternalId)?.shift();
    const step =
      scripted !== undefined ? scripted : (this.followerFallbacks.get(credentials.profileExternalId) ?? null);
    if (step instanceof Error) throw step;
    return { followers: typeof step === 'function' ? await step() : step };
  }
}

// ── App de teste ────────────────────────────────────────────────────────────

/** Relógio da coleta, controlado pelo teste. */
export interface TestClock {
  now(): Date;
  set(instant: Date | string): void;
  /** Avança (ou recua, com valor negativo) o relógio. */
  advance(seconds: number): void;
}

/**
 * Ajustes da coleta para os testes: o agendador não roda sozinho (intervalo longo), a mesma entrega pode ser
 * medida várias vezes seguidas, as esperas por erro não têm folga aleatória e o aviso à tela sai quase na hora.
 * A cadência e os demais tempos ficam nos padrões de produção — o relógio é que anda.
 */
export const FAST_METRICS_TUNING: Partial<MetricsTuning> = {
  schedulerIntervalSeconds: 3_600,
  minRecollectSeconds: 0,
  retryJitterRatio: 0,
  notifyWindowSeconds: 0.05,
};

export interface MetricsTestApp extends TestApp {
  /** Redes falsas de métricas. */
  adapters: FakeMetricsAdapters;
  /** Redes falsas de login e renovação de tokens (as mesmas de connections.ts). */
  oauth: FakeOAuthProviders;
  /** Tempos e tetos da coleta em vigor neste app (pode alterar durante o teste). */
  tuning: MetricsTuning;
  clock: TestClock;
  collector: MetricsCollectorService;
  dispatcher: MetricsDispatcherService;
  notifier: MetricsNotifierService;
  drafts: FakeDraftAdapters;
}

/** Registro de publicação em que só o TikTok existe, e só para o acompanhamento de rascunhos. */
export class FakeDraftAdapters extends PublishAdapters {
  readonly calls: string[] = [];
  private readonly replies = new Map<string, (DraftCheck | Error)[]>();

  private readonly tiktok: PublishAdapter = {
    network: 'TIKTOK',
    destinations: ['TIKTOK_VIDEO'],
    publish: () => Promise.reject(new Error('FakeDraftAdapters não publica')),
    checkDraft: ({ externalId }) => {
      this.calls.push(externalId);
      const queue = this.replies.get(externalId) ?? [];
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve(reply ?? { status: 'draft' });
    },
  };

  /** Respostas em ordem; a última se repete. */
  script(externalId: string, ...replies: (DraftCheck | Error)[]): void {
    this.replies.set(externalId, replies);
  }

  get(destination: Destination): PublishAdapter {
    if (destination === 'TIKTOK_VIDEO') return this.tiktok;
    throw new ProviderError('UNKNOWN', 'Destino não configurado neste servidor de teste.', {
      code: 'NOT_CONFIGURED',
    });
  }

  reset(): void {
    this.calls.length = 0;
    this.replies.clear();
  }
}

/**
 * `createTestApp` com PROCESS_ROLE=all e METRICS_ENABLED=true (agendador registrado e consumidor da fila ligado),
 * `MetricsAdapters` e `OAuthProviders` falsos e o relógio da coleta controlado. `tuning` sobrescreve
 * FAST_METRICS_TUNING.
 */
export async function createMetricsTestApp(
  env: EnvOverrides = {},
  tuning: Partial<MetricsTuning> = {},
): Promise<MetricsTestApp> {
  const adapters = new FakeMetricsAdapters();
  const oauth = new FakeOAuthProviders();
  const drafts = new FakeDraftAdapters();
  let current = new Date();
  const clock: TestClock = {
    now: () => new Date(current),
    set(instant) {
      current = new Date(instant);
    },
    advance(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
  const settings = Object.assign(new MetricsTuning(), FAST_METRICS_TUNING, tuning, {
    now: () => clock.now(),
  });
  const ctx = await createTestApp(
    { PROCESS_ROLE: 'all', METRICS_ENABLED: 'true', DATABASE_POOL_MAX: '10', ...env },
    {
      configure: (builder) =>
        builder
          .overrideProvider(MetricsAdapters)
          .useValue(adapters)
          .overrideProvider(OAuthProviders)
          .useValue(oauth)
          .overrideProvider(MetricsTuning)
          .useValue(settings)
          .overrideProvider(PublishAdapters)
          .useValue(drafts),
    },
  );
  return {
    ...ctx,
    adapters,
    oauth,
    tuning: settings,
    clock,
    collector: ctx.app.get(MetricsCollectorService),
    dispatcher: ctx.app.get(MetricsDispatcherService),
    notifier: ctx.app.get(MetricsNotifierService),
    drafts,
  };
}

/** Uma publicação com UMA entrega DRAFT_SENT do TikTok (rascunho entregue em `sentAt`), já vencida para o acompanhamento. */
export async function createDraftTarget(
  ctx: TestApp,
  options: {
    workspaceId: string;
    createdById: string;
    profile: Pick<Profile, 'id' | 'network'>;
    sentAt: Date;
  },
): Promise<PublicationTarget & { externalId: string }> {
  const externalId = `v_inbox_file~v2.${randomUUID()}`;
  const { targets } = await createPublishingFixture(ctx, {
    workspaceId: options.workspaceId,
    createdById: options.createdById,
    targets: [
      {
        profile: options.profile,
        destination: 'TIKTOK_VIDEO',
        status: 'DRAFT_SENT',
        finishedAt: options.sentAt,
        queuedAt: options.sentAt,
        startedAt: options.sentAt,
        externalId,
      },
    ],
  });
  const target = await ctx.prisma.publicationTarget.update({
    where: { id: (targets[0] as PublicationTarget).id },
    data: { nextMetricsAt: options.sentAt },
  });
  return target as PublicationTarget & { externalId: string };
}

// ── Fábricas ────────────────────────────────────────────────────────────────

export interface PublishedTargetOptions {
  workspaceId: string;
  createdById: string;
  profile: Pick<Profile, 'id' | 'network'>;
  /** Padrão: o destino padrão da rede do perfil (YouTube: Shorts). */
  destination?: Destination;
  publishedAt: Date;
  /** Identificador do post na rede. Padrão: único. `null` = entrega sem identificador. */
  externalId?: string | null;
  /** Padrão: `publishedAt` (a coleta já está vencida). `null` = sem coleta agendada. */
  nextMetricsAt?: Date | null;
}

/** Uma publicação com UMA entrega PUBLISHED, como o worker de publicação deixaria. */
export async function createPublishedTarget(
  ctx: TestApp,
  options: PublishedTargetOptions,
): Promise<PublicationTarget & { externalId: string }> {
  const externalId = options.externalId === undefined ? `post-${randomUUID()}` : options.externalId;
  const { targets } = await createPublishingFixture(ctx, {
    workspaceId: options.workspaceId,
    createdById: options.createdById,
    targets: [
      {
        profile: options.profile,
        destination: options.destination ?? DEFAULT_DESTINATION[options.profile.network],
        status: 'PUBLISHED',
        publishedAt: options.publishedAt,
        ...(externalId === null ? {} : { externalId }),
      },
    ],
  });
  const target = await ctx.prisma.publicationTarget.update({
    where: { id: (targets[0] as PublicationTarget).id },
    data: {
      nextMetricsAt: options.nextMetricsAt === undefined ? options.publishedAt : options.nextMetricsAt,
    },
  });
  return target as PublicationTarget & { externalId: string };
}

const dayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/**
 * Linha diária de uma entrega a partir dos GANHOS daquele dia (o acumulado é calculado: ganhos dos dias já
 * gravados + o ganho informado). Métrica omitida = a rede não fornece (acumulado null, ganho 0).
 * Grave os dias em ordem cronológica.
 */
export async function addTargetDay(
  ctx: TestApp,
  target: Pick<PublicationTarget, 'id' | 'workspaceId' | 'profileId' | 'destination'>,
  day: string,
  gains: Partial<Record<PostMetricKey, number>>,
  collectedAt: Date = new Date(`${day}T15:00:00.000Z`),
): Promise<TargetMetricDaily> {
  const before = await ctx.prisma.targetMetricDaily.aggregate({
    where: { targetId: target.id, date: { lt: dayDate(day) } },
    _sum: { viewsDelta: true, likesDelta: true, commentsDelta: true, sharesDelta: true, savesDelta: true },
  });
  const values: Partial<Record<PostMetricKey | `${PostMetricKey}Delta`, number>> = {};
  for (const metric of POST_METRIC_KEYS) {
    const gain = gains[metric];
    if (gain === undefined) continue;
    values[metric] = (before._sum[`${metric}Delta`] ?? 0) + gain;
    values[`${metric}Delta`] = gain;
  }
  return ctx.prisma.targetMetricDaily.create({
    data: {
      targetId: target.id,
      date: dayDate(day),
      workspaceId: target.workspaceId,
      profileId: target.profileId,
      destination: target.destination,
      ...values,
      collectedAt,
    },
  });
}

/** Linha diária de seguidores de um perfil. */
export async function addProfileDay(
  ctx: TestApp,
  profile: Pick<Profile, 'id' | 'workspaceId'>,
  day: string,
  values: { followers: number | null; gained?: number },
  collectedAt: Date = new Date(`${day}T15:00:00.000Z`),
): Promise<ProfileMetricDaily> {
  return ctx.prisma.profileMetricDaily.create({
    data: {
      profileId: profile.id,
      date: dayDate(day),
      workspaceId: profile.workspaceId,
      followers: values.followers,
      followersDelta: values.gained ?? 0,
      collectedAt,
    },
  });
}

/** As linhas diárias de uma entrega, da mais antiga para a mais recente, com o dia como texto (AAAA-MM-DD). */
export async function targetDays(
  ctx: TestApp,
  targetId: string,
): Promise<(TargetMetricDaily & { day: string })[]> {
  const rows = await ctx.prisma.targetMetricDaily.findMany({ where: { targetId }, orderBy: { date: 'asc' } });
  return rows.map((row) => ({ ...row, day: row.date.toISOString().slice(0, 10) }));
}

/** As linhas diárias de um perfil, da mais antiga para a mais recente, com o dia como texto (AAAA-MM-DD). */
export async function profileDays(
  ctx: TestApp,
  profileId: string,
): Promise<(ProfileMetricDaily & { day: string })[]> {
  const rows = await ctx.prisma.profileMetricDaily.findMany({
    where: { profileId },
    orderBy: { date: 'asc' },
  });
  return rows.map((row) => ({ ...row, day: row.date.toISOString().slice(0, 10) }));
}

/** Derruba o cache do Dashboard de uma área (o que a coleta faz ao gravar métricas novas). */
export async function clearDashboardCache(ctx: TestApp, workspaceId: string): Promise<void> {
  await invalidateDashboardCache(ctx.app.get(CacheService), workspaceId);
}
