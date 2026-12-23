import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { MetricsCollectMessage } from '../../infra/amqp/messages.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { POST_METRIC_KEYS, type PostMetricKey } from '../../providers/metrics/metrics-catalog.js';
import {
  asPermalinkResolver,
  isPostNotFound,
  type PostMetricsInput,
} from '../../providers/metrics/metrics-common.js';
import {
  MetricsAdapters,
  type PostMetrics,
  type ProfileCredentials,
  ProviderError,
  PublishAdapters,
} from '../../providers/provider.types.js';
import { asDraftTracker, type DraftInspection, type DraftTracker } from '../../providers/publish/draft-tracking.js';
import { facebookFormatOf } from '../../providers/publish/facebook-permalink.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { ProfileCredentialsService } from '../connections/profile-credentials.service.js';
import { PublicationStateService } from '../publications/publication-state.service.js';
import { addSeconds, clampSeconds, describeError, retryDelaySeconds } from '../publishing/publishing.utils.js';
import { DraftPromotionService } from './draft-promotion.service.js';
import { MetricsNotifierService } from './metrics-notifier.service.js';
import { failureCountKey, profileHoldKey } from './metrics.keys.js';
import { MetricsTuning } from './metrics.tuning.js';
import { appDayDate, dailyGain, nextCollectionAt, pastCollectWindow } from './metrics.utils.js';

/**
 * O que aconteceu com uma mensagem de `metricas.coletar`:
 *   collected  números gravados
 *   skipped    perfil desconectado, conexão fora de ACTIVE ou área desativada: pulado sem erro
 *   stopped    o post não existe mais (ou a entrega não tem como ser medida): a coleta dela acabou
 *   retry      falha passageira da rede: nova tentativa com espera crescente
 *   waiting    limite da rede: adiada pelo prazo informado
 *   auth       a rede recusou o token: a conexão foi avisada; tenta de novo no próximo horário
 *   failed     erro definitivo que não é "post apagado": nova tentativa em `errorRetrySeconds`
 *   ignored    mensagem repetida ou atrasada (entrega inexistente, não publicada ou medida agora há pouco)
 *   deferred   não deu para agir (banco ou Redis fora do ar): o prazo da fila vence e o agendador recoloca
 *   draft      (rascunho do TikTok) ainda não virou post: conferido de novo no próximo horário
 *   promoted   (rascunho do TikTok) virou post público: a entrega passou a PUBLISHED e as métricas começam
 */
export type MetricsCollectResult =
  | 'collected'
  | 'skipped'
  | 'stopped'
  | 'retry'
  | 'waiting'
  | 'auth'
  | 'failed'
  | 'ignored'
  | 'deferred'
  | 'draft'
  | 'promoted';

const connectionSelect = {
  status: true,
  removedAt: true,
  socialAccount: { select: { status: true } },
} as const satisfies Prisma.ProfileSelect;

const targetSelect = {
  id: true,
  workspaceId: true,
  publicationId: true,
  profileId: true,
  destination: true,
  network: true,
  status: true,
  externalId: true,
  permalink: true,
  platformState: true,
  publishedAt: true,
  finishedAt: true,
  metricsAt: true,
  publication: { select: { workspace: { select: { active: true } } } },
  profile: { select: connectionSelect },
} as const satisfies Prisma.PublicationTargetSelect;
type TargetRow = Prisma.PublicationTargetGetPayload<{ select: typeof targetSelect }>;

const profileSelect = {
  id: true,
  workspaceId: true,
  network: true,
  followerCount: true,
  workspace: { select: { active: true } },
  ...connectionSelect,
} as const satisfies Prisma.ProfileSelect;
type ProfileRow = Prisma.ProfileGetPayload<{ select: typeof profileSelect }>;

type DeltaKey = `${PostMetricKey}Delta`;
const deltaKey = (metric: PostMetricKey): DeltaKey => `${metric}Delta`;

/** As credenciais não saíram (conexão expirada, renovação indisponível): a rede nem chegou a ser chamada. */
class CredentialsUnavailable extends Error {
  constructor(readonly reason: unknown) {
    super('Credenciais indisponíveis');
  }
}

/** O perfil pode ser medido agora? (conectado, e perfil e conta ACTIVE) */
function isConnected(profile: Prisma.ProfileGetPayload<{ select: typeof connectionSelect }>): boolean {
  return (
    profile.removedAt === null &&
    profile.status === 'ACTIVE' &&
    profile.socialAccount !== null &&
    profile.socialAccount.status === 'ACTIVE'
  );
}

/**
 * CONSUMIDOR DE `metricas.coletar` (RF-03, RF-05, RF-06) — busca os números na rede e grava o dia. Só existe com
 * METRICS_ENABLED e só consome no papel de worker, com METRICS_CONCURRENCY mensagens ao mesmo tempo.
 *
 * ENTREGA `{ kind: 'target', id }` — em UMA transação:
 *   - grava a linha de HOJE (dia de Brasília) em `TargetMetricDaily`, com o acumulado e o ganho do dia;
 *   - atualiza o acumulado e `metricsAt` na entrega;
 *   - define o próximo `nextMetricsAt` pela idade do post (`nextCollectionAt`), ou null no fim do período.
 *
 *   GANHO DO DIA = acumulado de agora − soma dos ganhos dos dias ANTERIORES (que é o acumulado até ontem). Então:
 *     primeira medição da entrega        o ganho é o próprio acumulado;
 *     outra coleta no mesmo dia          sobrescreve a linha e recalcula contra os dias anteriores;
 *     dia sem coleta                     o ganho dele aparece no dia da coleta seguinte (a soma continua batendo);
 *     métrica que a rede não fornece     acumulado `null` e ganho 0. Se a rede só não mandou DESTA vez (dado
 *                                        atrasado), a linha do dia e a entrega conservam o último valor conhecido;
 *     acumulado que cai                  ganho NEGATIVO naquele dia (variação líquida) — ver `dailyGain`.
 *
 * PERFIL `{ kind: 'profile', id }` — total de seguidores na linha de HOJE de `ProfileMetricDaily`; o ganho é a
 *   diferença para a última medição de um dia anterior, e 0 na primeira medição. Atualiza `Profile.followerCount`.
 *
 * ERROS DA REDE NUNCA MUDAM A SITUAÇÃO DA ENTREGA; só decidem quando tentar de novo:
 *   post apagado     para de coletar (`nextMetricsAt = null`)
 *   AUTH             `reportAuthFailure`; se a rede aceitou renovar o acesso, repete na hora; senão, volta no
 *                    próximo horário (e é pulada enquanto a conexão não estiver ACTIVE)
 *   RATE_LIMIT       adia pelo prazo informado (ou `rateLimitDefaultSeconds`)
 *   TRANSIENT        nova tentativa com espera crescente
 *   demais           nova tentativa em `errorRetrySeconds`, com o motivo no log
 * Perfil desconectado ou conexão expirada: pula sem erro e sem chamar a rede.
 *
 * LINK DO FACEBOOK (decisão de 22/12/2026) — entrega publicada do Facebook que ficou sem link (publicada antes de
 *   o adaptador passar a buscá-lo, ou gravada sem ele) ganha o link nesta coleta: `fetchPostPermalink` do adaptador
 *   de métricas (a API e, na falta, o endereço canônico). Melhor esforço; não interfere nos números.
 *
 * RASCUNHO DO TIKTOK (DRAFT_SENT, decisão D15) — a "coleta" é o ACOMPANHAMENTO, na cadência `draftCadence`
 *   contada do envio (`finishedAt`). O post é identificado por três caminhos (docs/integracoes.md §8.11), sempre
 *   pela mesma transição condicional de `DraftPromotionService` (nunca duplica):
 *     a) consulta de situação   `inspectDraft` do adaptador de publicação (POST /v2/post/publish/status/fetch/);
 *     b) webhook                modules/webhooks promove direto, ou adianta este acompanhamento;
 *     c) lista de vídeos        só quando a consulta diz "concluído" sem dar o id: `listRecentPosts` +
 *                               `matchFromVideoList` (casamento conservador; na dúvida, segue rascunho).
 *     virou post público     DRAFT_SENT → PUBLISHED (condicional): publishedAt, externalId = id público, link,
 *                            nextMetricsAt = agora + FIRST_METRICS_DELAY_SECONDS; auditado e avisado à tela;
 *     ainda rascunho         próximo horário; passou de METRICS_COLLECT_DAYS: para e fica DRAFT_SENT;
 *     FAILED na rede         DECISÃO: continua DRAFT_SENT (o Octopus entregou o rascunho; não é erro de envio), com o
 *                            motivo em errorCode/errorMessage (sem errorKind), e o acompanhamento para;
 *     PERMISSION             (ex.: `scope_not_authorized`: a doc não diz se a consulta de status aceita só
 *                            `video.upload`) o acompanhamento para, sem mexer na entrega nem na conexão;
 *     demais erros           a mesma classificação da coleta (AUTH, RATE_LIMIT, TRANSIENT...).
 *   Entrega DRAFT_SENT não gera números: nada é gravado em `TargetMetricDaily` antes de virar post.
 *
 * O handler nunca lança: nada vai para a fila morta por erro tratado. Mensagem repetida é inofensiva (a mesma
 * linha do dia é regravada). Depois de gravar, avisa `MetricsNotifierService` (cache do Dashboard + tempo real).
 */
@Injectable()
export class MetricsCollectorService implements OnModuleInit {
  private readonly logger = new Logger(MetricsCollectorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly cache: CacheService,
    private readonly consumers: ConsumerRegistry,
    private readonly adapters: MetricsAdapters,
    private readonly credentials: ProfileCredentialsService,
    private readonly notifier: MetricsNotifierService,
    private readonly tuning: MetricsTuning,
    private readonly publishAdapters: PublishAdapters,
    private readonly drafts: DraftPromotionService,
    private readonly publicationState: PublicationStateService,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.METRICS_ENABLED) return;
    this.consumers.register(
      QUEUES.METRICS_COLLECT,
      async (message) => {
        await this.handle(message);
      },
      { concurrency: this.config.env.METRICS_CONCURRENCY },
    );
  }

  /** Processa uma mensagem. Nunca lança. */
  async handle(message: MetricsCollectMessage): Promise<MetricsCollectResult> {
    try {
      return message.kind === 'target'
        ? await this.collectTarget(message.id)
        : await this.collectProfile(message.id);
    } catch (error) {
      this.logger.error(
        `Coleta de métricas (${message.kind} ${message.id}) não concluída: ${describeError(error)}`,
      );
      return 'deferred';
    }
  }

  // ── Entrega ───────────────────────────────────────────────────────────────
  private async collectTarget(targetId: string): Promise<MetricsCollectResult> {
    const target = await this.prisma.publicationTarget.findUnique({
      where: { id: targetId },
      select: targetSelect,
    });
    if (target?.status === 'DRAFT_SENT') return this.trackDraft(target);
    if (!target || target.status !== 'PUBLISHED') return 'ignored';
    // Área desativada: fica como está; o agendador volta a enfileirar quando a área for reativada.
    if (!target.publication.workspace.active) return 'skipped';

    const now = this.tuning.now();
    const { externalId, publishedAt } = target;
    if (!externalId || !publishedAt) {
      await this.schedule(target, null);
      return 'stopped';
    }
    if (
      target.metricsAt &&
      now.getTime() - target.metricsAt.getTime() < this.tuning.minRecollectSeconds * 1000
    ) {
      return 'ignored';
    }

    const regular = nextCollectionAt(publishedAt, now, this.cadence());
    if (!isConnected(target.profile)) {
      await this.schedule(target, regular);
      return 'skipped';
    }

    let metrics: PostMetrics;
    try {
      const adapter = this.adapters.get(target.network);
      // Facebook: o mesmo destino publica Reel ou vídeo comum; o formato fica no estado gravado pelo adaptador.
      const format = target.network === 'FACEBOOK' ? facebookFormatOf(target.platformState) : undefined;
      metrics = await this.withCredentials(target.profileId, async (credentials) => {
        const input: PostMetricsInput = {
          destination: target.destination,
          credentials,
          externalId,
          publishedAt,
          ...(format ? { format } : {}),
        };
        await this.fillPermalink(target, adapter, input);
        return adapter.fetchPostMetrics(input);
      });
    } catch (error) {
      const failure = await this.classify('target', target.id, error, now);
      if (failure.result === 'stopped') {
        this.logger.log(`Entrega ${target.id}: o post não existe mais na rede; a coleta foi encerrada.`);
        await this.schedule(target, null);
        return 'stopped';
      }
      const retryAt = failure.waitSeconds === null ? regular : addSeconds(now, failure.waitSeconds);
      await this.schedule(
        target,
        retryAt && !pastCollectWindow(publishedAt, retryAt, this.collectDays()) ? retryAt : null,
      );
      return failure.result;
    }

    const stored = await this.storeTarget(target, metrics, now, regular);
    if (!stored) return 'ignored';
    await this.cache.del(failureCountKey('target', target.id));
    this.notifier.notify(target.workspaceId);
    return 'collected';
  }

  private async storeTarget(
    target: TargetRow,
    metrics: PostMetrics,
    now: Date,
    next: Date | null,
  ): Promise<boolean> {
    const day = appDayDate(now);
    return this.prisma.$transaction(async (tx) => {
      // Uma coleta por vez para a mesma entrega (mensagem repetida em outro consumidor): a segunda espera a
      // primeira gravar e recalcula em cima dela.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM publication_targets WHERE id = ${target.id}::uuid AND status = 'PUBLISHED' FOR UPDATE`;
      if (locked.length === 0) return false;

      // Acumulado até o dia anterior = soma dos ganhos já gravados (vale também quando há dias sem coleta ou
      // dias em que a rede não mandou a métrica).
      const before = await tx.targetMetricDaily.aggregate({
        where: { targetId: target.id, date: { lt: day } },
        _sum: {
          viewsDelta: true,
          likesDelta: true,
          commentsDelta: true,
          sharesDelta: true,
          savesDelta: true,
        },
      });

      const values: Partial<Record<PostMetricKey, number>> = {};
      const gains: Partial<Record<DeltaKey, number>> = {};
      for (const metric of POST_METRIC_KEYS) {
        const value = metrics[metric];
        // null = a rede não forneceu: não apaga o que uma coleta anterior tenha gravado.
        if (value === null) continue;
        values[metric] = value;
        gains[deltaKey(metric)] = dailyGain(value, before._sum[deltaKey(metric)] ?? 0);
      }

      await tx.targetMetricDaily.upsert({
        where: { targetId_date: { targetId: target.id, date: day } },
        create: {
          targetId: target.id,
          date: day,
          workspaceId: target.workspaceId,
          profileId: target.profileId,
          destination: target.destination,
          ...values,
          ...gains,
          collectedAt: now,
        },
        update: { ...values, ...gains, collectedAt: now },
      });
      await tx.publicationTarget.update({
        where: { id: target.id },
        data: { ...values, metricsAt: now, nextMetricsAt: next },
      });
      return true;
    });
  }

  /**
   * Entrega publicada do Facebook sem link: busca e grava (a API ou o endereço canônico). Melhor esforço — nunca
   * lança e nunca troca um link já gravado.
   */
  private async fillPermalink(
    target: TargetRow,
    adapter: ReturnType<MetricsAdapters['get']>,
    input: PostMetricsInput,
  ): Promise<void> {
    if (target.permalink || target.network !== 'FACEBOOK') return;
    const resolver = asPermalinkResolver(adapter);
    if (!resolver) return;
    try {
      const permalink = await resolver.fetchPostPermalink(input);
      if (!permalink) return;
      const { count } = await this.prisma.publicationTarget.updateMany({
        where: { id: target.id, workspaceId: target.workspaceId, status: 'PUBLISHED', permalink: null },
        data: { permalink: permalink.slice(0, 2_000) },
      });
      if (count === 0) return;
      target.permalink = permalink;
      await this.publicationState.notifyTarget({
        id: target.id,
        workspaceId: target.workspaceId,
        publicationId: target.publicationId,
        profileId: target.profileId,
        destination: target.destination,
        status: 'PUBLISHED',
      });
    } catch (error) {
      this.logger.debug(`Entrega ${target.id}: link do post não obtido (${describeError(error)}).`);
    }
  }

  /** Grava só o próximo horário da coleta (ou null = não coletar mais). A situação da entrega não muda aqui. */
  private async schedule(target: TargetRow, next: Date | null): Promise<void> {
    await this.prisma.publicationTarget.updateMany({
      where: { id: target.id, workspaceId: target.workspaceId, status: target.status },
      data: { nextMetricsAt: next },
    });
  }

  // ── Rascunho do TikTok (DRAFT_SENT) ───────────────────────────────────────
  private async trackDraft(target: TargetRow): Promise<MetricsCollectResult> {
    if (!target.publication.workspace.active) return 'skipped';
    const now = this.tuning.now();
    const { externalId, finishedAt: sentAt } = target;
    if (!externalId || !sentAt) {
      await this.schedule(target, null);
      return 'stopped';
    }
    const draftCadence = { ...this.cadence(), cadence: this.tuning.draftCadence };
    const regular = nextCollectionAt(sentAt, now, draftCadence);
    if (!isConnected(target.profile)) {
      await this.schedule(target, regular);
      return 'skipped';
    }

    let inspection: DraftInspection;
    let credentialsUsed: ProfileCredentials | null = null;
    let tracker: DraftTracker | null;
    try {
      const adapter = this.publishAdapters.get(target.destination);
      tracker = asDraftTracker(adapter);
      const checkDraft = adapter.checkDraft?.bind(adapter);
      if (!tracker && !checkDraft) {
        await this.schedule(target, null);
        return 'stopped';
      }
      const inspector = tracker;
      inspection = await this.withCredentials(target.profileId, async (credentials) => {
        credentialsUsed = credentials;
        if (inspector) return inspector.inspectDraft({ credentials, externalId });
        const check = await checkDraft!({ credentials, externalId });
        return check.status === 'draft' ? { status: 'draft' as const, completed: false } : check;
      });
    } catch (error) {
      const cause = error instanceof CredentialsUnavailable ? error.reason : error;
      if (cause instanceof ProviderError && cause.kind === 'PERMISSION' && cause === error) {
        // NÃO VERIFICADO (§8.9): se a consulta de status exigir outra permissão, o acompanhamento para aqui.
        this.logger.warn(
          `Entrega ${target.id}: o TikTok recusou a consulta do rascunho (${describeError(cause)}); ` +
            'o acompanhamento foi encerrado.',
        );
        await this.schedule(target, null);
        return 'stopped';
      }
      const failure = await this.classify('target', target.id, error, now);
      if (failure.result === 'stopped') {
        await this.schedule(target, null);
        return 'stopped';
      }
      const retryAt = failure.waitSeconds === null ? regular : addSeconds(now, failure.waitSeconds);
      await this.schedule(
        target,
        retryAt && !pastCollectWindow(sentAt, retryAt, this.collectDays()) ? retryAt : null,
      );
      return failure.result;
    }

    await this.cache.del(failureCountKey('target', target.id));
    if (inspection.status === 'failed') {
      await this.drafts.markFailed(target, inspection, now);
      return 'stopped';
    }
    if (inspection.status === 'published') {
      // Caminho (a): a consulta de situação trouxe o id público.
      return (await this.drafts.promote(target, inspection, now, 'status')) ? 'promoted' : 'ignored';
    }
    // Caminho (c): a pessoa concluiu o post, mas a rede não deu o id — procura na lista de vídeos da conta.
    if (inspection.completed && tracker && credentialsUsed) {
      const post = await this.findInVideoList(target, tracker, credentialsUsed, externalId, sentAt);
      if (post) {
        const promoted = await this.drafts.promote(
          target,
          { externalId: post.id, permalink: post.permalink, publishedAt: post.createdAt },
          now,
          'video_list',
        );
        return promoted ? 'promoted' : 'ignored';
      }
    }
    await this.schedule(target, regular);
    return 'draft';
  }

  /** Reserva pela lista de vídeos: melhor esforço — qualquer erro aqui só adia a identificação. */
  private async findInVideoList(
    target: TargetRow,
    tracker: DraftTracker,
    credentials: ProfileCredentials,
    draftExternalId: string,
    sentAt: Date,
  ): Promise<Awaited<ReturnType<DraftPromotionService['matchFromVideoList']>>> {
    try {
      const posts = await tracker.listRecentPosts({ credentials, draftExternalId });
      return await this.drafts.matchFromVideoList(target, sentAt, posts);
    } catch (error) {
      this.logger.warn(
        `Entrega ${target.id}: a lista de vídeos da conta não pôde ser consultada (${describeError(error)}).`,
      );
      return null;
    }
  }

  // ── Perfil ────────────────────────────────────────────────────────────────
  private async collectProfile(profileId: string): Promise<MetricsCollectResult> {
    const profile = await this.prisma.profile.findUnique({ where: { id: profileId }, select: profileSelect });
    if (!profile) return 'ignored';
    if (!profile.workspace.active || !isConnected(profile)) return 'skipped';

    const now = this.tuning.now();
    let followers: number | null;
    try {
      const adapter = this.adapters.get(profile.network);
      const result = await this.withCredentials(profile.id, (credentials) =>
        adapter.fetchProfileMetrics({ credentials }),
      );
      followers = result.followers;
    } catch (error) {
      const failure = await this.classify('profile', profile.id, error, now);
      // Sem coluna de "próxima medição" no perfil: a espera é a marca que segura o perfil no agendador.
      if (failure.waitSeconds !== null) {
        await this.cache.setJson(
          profileHoldKey(profile.id),
          now.toISOString(),
          Math.max(1, failure.waitSeconds),
        );
      }
      return failure.result === 'stopped' ? 'failed' : failure.result;
    }

    await this.storeProfile(profile, followers, now);
    await this.cache.del(failureCountKey('profile', profile.id), profileHoldKey(profile.id));
    this.notifier.notify(profile.workspaceId);
    return 'collected';
  }

  private async storeProfile(profile: ProfileRow, followers: number | null, now: Date): Promise<void> {
    const day = appDayDate(now);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM profiles WHERE id = ${profile.id}::uuid FOR UPDATE`;

      // null = a rede não informou o total: a linha do dia existe (o perfil foi medido), sem número e sem ganho.
      let measured: { followers: number; followersDelta: number } | null = null;
      if (followers !== null) {
        const previous = await tx.profileMetricDaily.findFirst({
          where: { profileId: profile.id, date: { lt: day }, followers: { not: null } },
          orderBy: { date: 'desc' },
          select: { followers: true },
        });
        // Primeira medição (não há dia anterior): ganho 0 — esses seguidores já existiam antes de o Octopus medir.
        const base = previous?.followers ?? null;
        measured = { followers, followersDelta: base === null ? 0 : followers - base };
      }

      await tx.profileMetricDaily.upsert({
        where: { profileId_date: { profileId: profile.id, date: day } },
        create: {
          profileId: profile.id,
          date: day,
          workspaceId: profile.workspaceId,
          ...(measured ?? {}),
          collectedAt: now,
        },
        update: { ...(measured ?? {}), collectedAt: now },
      });
      if (followers !== null && followers !== profile.followerCount) {
        await tx.profile.update({ where: { id: profile.id }, data: { followerCount: followers } });
      }
    });
  }

  // ── Rede e erros ──────────────────────────────────────────────────────────
  /**
   * Chama a rede com as credenciais do perfil. Token recusado (AUTH) é relatado à conexão; se a rede aceitou
   * renovar o acesso, a chamada é repetida UMA vez com as credenciais novas.
   */
  private async withCredentials<T>(
    profileId: string,
    call: (credentials: ProfileCredentials) => Promise<T>,
  ): Promise<T> {
    const credentials = await this.credentialsOf(profileId);
    try {
      return await call(credentials);
    } catch (error) {
      if (!(error instanceof ProviderError) || error.kind !== 'AUTH') throw error;
      const outcome = await this.credentials.reportAuthFailure(profileId, error.message);
      if (outcome !== 'RENEWED') throw error;
      return call(await this.credentialsOf(profileId));
    }
  }

  private async credentialsOf(profileId: string): Promise<ProfileCredentials> {
    try {
      return await this.credentials.getForProfile(profileId);
    } catch (error) {
      throw new CredentialsUnavailable(error);
    }
  }

  /**
   * Decide o que fazer com uma falha. `waitSeconds` null = voltar no próximo horário normal (entrega) ou quando
   * a marca do agendador vencer (perfil). Erro que não é da rede (banco, defeito) sobe: `handle` registra e a
   * mensagem é dada como adiada.
   */
  private async classify(
    kind: 'target' | 'profile',
    id: string,
    error: unknown,
    now: Date,
  ): Promise<{ result: MetricsCollectResult; waitSeconds: number | null }> {
    if (isPostNotFound(error)) return { result: 'stopped', waitSeconds: null };

    const withoutCredentials = error instanceof CredentialsUnavailable;
    const cause = withoutCredentials ? error.reason : error;
    if (!(cause instanceof ProviderError)) throw cause;

    switch (cause.kind) {
      case 'AUTH':
        // Conexão já marcada (ou marcada agora por `reportAuthFailure`): nada a esperar além do horário normal.
        return { result: withoutCredentials ? 'skipped' : 'auth', waitSeconds: null };
      case 'RATE_LIMIT':
        return {
          result: 'waiting',
          waitSeconds: clampSeconds(
            cause.retryAfterSeconds,
            this.tuning.rateLimitMinSeconds,
            this.tuning.rateLimitMaxSeconds,
            this.tuning.rateLimitDefaultSeconds,
          ),
        };
      case 'TRANSIENT': {
        const attempt = await this.countFailure(kind, id);
        this.logger.debug(
          `Coleta de métricas (${kind} ${id}) falhou (${attempt}ª vez): ${describeError(cause)}`,
        );
        return { result: 'retry', waitSeconds: retryDelaySeconds(attempt, this.tuning) };
      }
      default:
        this.logger.warn(
          `Coleta de métricas (${kind} ${id}) recusada pela rede em ${now.toISOString()}: ${describeError(cause)}`,
        );
        return { result: 'failed', waitSeconds: this.tuning.errorRetrySeconds };
    }
  }

  /** Falhas passageiras seguidas (contador no cache; sem Redis, cada falha conta como a primeira). */
  private async countFailure(kind: 'target' | 'profile', id: string): Promise<number> {
    const key = failureCountKey(kind, id);
    const current = await this.cache.getJson<unknown>(key);
    const attempt = (typeof current === 'number' && Number.isFinite(current) ? current : 0) + 1;
    await this.cache.setJson(key, attempt, Math.max(60, Math.ceil(this.tuning.retryMaxSeconds * 2)));
    return attempt;
  }

  private collectDays(): number {
    return this.tuning.collectDays ?? this.config.env.METRICS_COLLECT_DAYS;
  }

  private cadence(): { cadence: MetricsTuning['cadence']; minGapRatio: number; collectDays: number } {
    return {
      cadence: this.tuning.cadence,
      minGapRatio: this.tuning.minGapRatio,
      collectDays: this.collectDays(),
    };
  }
}
