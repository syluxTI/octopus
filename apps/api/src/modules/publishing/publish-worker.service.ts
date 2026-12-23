import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  DESTINATION_LABELS,
  type DestinationOptions,
  ERROR_KINDS,
  type ErrorKind,
  NETWORK_LABELS,
  NETWORKS,
  resolveTargetOptions,
  type TargetStatus,
} from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PublishMessage } from '../../infra/amqp/messages.js';
import { PUBLISH_QUEUE_BY_NETWORK } from '../../infra/amqp/topology.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import {
  type ProfileCredentials,
  ProviderError,
  type PublishAdapter,
  PublishAdapters,
  type PublishInput,
  type PublishMedia,
  type PublishOutcome,
} from '../../providers/provider.types.js';
import { isScopeMissing, missingPublishScopeError } from '../../providers/publish/publish-scopes.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { type AuditEntry, AuditService } from '../audit/audit.service.js';
import { ProfileCredentialsService } from '../connections/profile-credentials.service.js';
import { MediaAccess, MediaPurgedError } from '../media/media-access.js';
import { PublicationStateService } from '../publications/publication-state.service.js';
import { PublishLimitsService } from './publish-limits.service.js';
import { PublishingTuning } from './publishing.tuning.js';
import {
  addSeconds,
  assertJsonObject,
  clampSeconds,
  describeError,
  ERROR_MESSAGE_MAX,
  formatAppDateTime,
  formatDuration,
  isEmptyState,
  readState,
  retryDelaySeconds,
  safeErrorCode,
  safeErrorMessage,
} from './publishing.utils.js';

/**
 * O que aconteceu com uma mensagem de `publicar.*`:
 *   published  entrega PUBLISHED
 *   draft      entrega DRAFT_SENT (TikTok: rascunho na caixa de entrada da conta)
 *   pending    a rede ainda processa: segue PUBLISHING e será conferida de novo
 *   retry      falha passageira: voltou para SCHEDULED com espera
 *   waiting    limite da plataforma: WAITING_LIMIT até a liberação
 *   failed     FAILED, com o motivo
 *   ignored    mensagem repetida ou atrasada: a entrega não estava QUEUED (ou a área está desativada)
 *   busy       outra execução está com esta entrega agora
 *   released   o processo está encerrando: a entrega foi devolvida ao agendador
 *   lost       a entrega saiu das mãos deste processo no meio do envio (prazo ou trava perdidos)
 *   deferred   não deu para agir agora (Redis ou banco fora do ar): o prazo vence e o agendador recoloca
 */
export type PublishResult =
  | 'published'
  | 'draft'
  | 'pending'
  | 'retry'
  | 'waiting'
  | 'failed'
  | 'ignored'
  | 'busy'
  | 'released'
  | 'lost'
  | 'deferred';

export const AUDIT_TARGET_PUBLISHED = 'publication.target_published';
export const AUDIT_TARGET_FAILED = 'publication.target_failed';
export const AUDIT_TARGET_DRAFT_SENT = 'publication.target_draft_sent';

const targetSelect = {
  id: true,
  workspaceId: true,
  publicationId: true,
  profileId: true,
  destination: true,
  network: true,
  attempts: true,
  platformState: true,
  options: true,
  textTitle: true,
  textBody: true,
  publication: { select: { mediaAssetId: true } },
  profile: { select: { name: true, enabled: true, socialAccountId: true, removedAt: true } },
} as const satisfies Prisma.PublicationTargetSelect;
type TargetRow = Prisma.PublicationTargetGetPayload<{ select: typeof targetSelect }>;

interface Failure {
  kind: ErrorKind;
  code?: string | null | undefined;
  message: string;
  /** Frase acrescentada ao motivo (não é cortada pelo limite de tamanho). */
  suffix?: string;
}

/** Uma execução: do momento em que a trava da entrega é obtida até ser devolvida. */
class Run {
  readonly controller = new AbortController();
  target: TargetRow | undefined;
  /** Último estado conhecido do adaptador (o gravado no banco). */
  state: Record<string, unknown> | null = null;
  /** Prazo (`dueAt`) que ESTA execução gravou por último: a renovação só troca esse valor. */
  leaseUntil: Date | undefined;
  lockValidUntil: number;
  /** A entrega não é mais deste processo (trava ou prazo perdidos): nada mais é gravado. */
  lost = false;
  timedOut = false;
  /** Esta execução está gravando o resultado: a renovação do prazo não deve mais interferir. */
  settling = false;
  closed = false;
  authRetried = false;
  /** O adaptador devolveu "publicado" (ou "rascunho entregue"): daqui em diante nunca tratar como falha a tentar de novo. */
  publishedOutcome = false;
  /** Tokens em claro desta execução, para tirar de mensagens e logs. Vivem só enquanto ela dura. */
  secrets: string[] = [];
  heartbeat: NodeJS.Timeout | undefined;

  constructor(
    readonly targetId: string,
    readonly lockToken: string,
    lockTtlMs: number,
  ) {
    this.lockValidUntil = Date.now() + lockTtlMs;
  }

  close(): void {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.secrets = [];
  }
}

/**
 * CONSUMIDOR DAS FILAS `publicar.*` (RF-13 a RF-15, RNF-03, RNF-04) — um registro por rede, cada um com
 * PUBLISH_CONCURRENCY mensagens ao mesmo tempo: as redes e os perfis andam em paralelo e a falha de uma entrega
 * não segura as outras.
 *
 * Para cada mensagem `{ targetId }`:
 *  1. TRAVA da entrega no Redis (`publish:target:<id>`, renovada enquanto o envio anda): duas execuções nunca
 *     publicam a mesma entrega ao mesmo tempo.
 *  2. ASSUME: QUEUED → PUBLISHING por UPDATE condicional (e só de área ativa). Não alterou linha? A mensagem é
 *     repetida ou atrasada e é ignorada. O prazo (`dueAt`) é renovado a cada batida enquanto o envio anda.
 *  3. CONFERE antes de chamar a rede: perfil conectado e ligado, texto (o próprio da entrega, quando há; senão
 *     o do destino), opções efetivas, vídeo,
 *     adaptador, credenciais e limites da plataforma. O que não passa termina em FAILED com o motivo em pt-BR
 *     (ou WAITING_LIMIT, com a hora da liberação).
 *  4. CHAMA o adaptador, que grava o próprio estado na hora (`saveState` → `platformState`). O estado NUNCA é
 *     apagado aqui: novas tentativas, conferências e reenvios recebem o que estiver gravado e retomam dali.
 *  5. GRAVA o resultado (transições de ../publications/publication-state.ts, sempre condicionais a PUBLISHING),
 *     avisa a tela e recalcula a publicação.
 *
 * O handler NUNCA lança: falha passageira vira nova tentativa no banco (`dueAt`), e o que nem isso consegue
 * gravar fica com o prazo correndo para o agendador recolocar. Nada vai para a fila morta por erro tratado.
 * Sem post duplicado: estado gravado na hora + estado nunca apagado + trava por entrega.
 */
/** Código da falha de entrega cujo vídeo teve o arquivo removido para liberar espaço (decisão P6). */
export const MEDIA_PURGED_CODE = 'MEDIA_PURGED';
const MEDIA_PURGED_FAILURE = {
  kind: 'CONTENT',
  code: MEDIA_PURGED_CODE,
  message: 'O arquivo deste vídeo foi removido para liberar espaço; envie o vídeo de novo para publicar.',
} as const;

@Injectable()
export class PublishWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PublishWorkerService.name);
  private readonly inFlight = new Map<Run, Promise<PublishResult>>();
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly locks: LockService,
    private readonly cache: CacheService,
    private readonly consumers: ConsumerRegistry,
    private readonly adapters: PublishAdapters,
    private readonly credentials: ProfileCredentialsService,
    private readonly media: MediaAccess,
    private readonly limits: PublishLimitsService,
    private readonly state: PublicationStateService,
    private readonly audit: AuditService,
    private readonly tuning: PublishingTuning,
  ) {}

  onModuleInit(): void {
    for (const network of NETWORKS) {
      this.consumers.register(PUBLISH_QUEUE_BY_NETWORK[network], async (message) => {
        await this.handle(message);
      });
    }
  }

  /**
   * Encerramento: interrompe os envios em andamento pelo `signal` e devolve as entregas ao agendador (ficam
   * PUBLISHING com o prazo vencido; o adaptador retoma pelo estado gravado).
   */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    const tasks = [...this.inFlight.values()];
    for (const run of this.inFlight.keys()) run.controller.abort(new Error('O processo está encerrando'));
    if (tasks.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      Promise.allSettled(tasks).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), this.tuning.shutdownWaitMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!finished) {
      this.logger.warn('Envios ainda em andamento no encerramento: serão retomados quando o prazo vencer.');
    }
  }

  /** Envios em andamento neste processo (diagnóstico e testes). */
  get inFlightCount(): number {
    return this.inFlight.size;
  }

  /** Processa uma mensagem de `publicar.*`. Idempotente e nunca lança. */
  async handle(message: PublishMessage): Promise<PublishResult> {
    const { targetId } = message;
    if (this.stopping) {
      await this.handBack(targetId);
      return 'released';
    }

    const lockTtlMs = this.lockTtlMs();
    let token: string | null;
    try {
      token = await this.locks.acquire(lockName(targetId), lockTtlMs);
    } catch (error) {
      this.logger.error(
        `Entrega ${targetId}: trava indisponível (${describeError(error)}). O agendador recoloca na fila.`,
      );
      return 'deferred';
    }
    if (token === null) {
      await this.handBack(targetId, this.tuning.busyRetrySeconds);
      return 'busy';
    }

    const run = new Run(targetId, token, lockTtlMs);
    const task = this.execute(run);
    this.inFlight.set(run, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(run);
    }
  }

  private async execute(run: Run): Promise<PublishResult> {
    try {
      return await this.process(run);
    } catch (error) {
      return await this.onUnexpected(run, error);
    } finally {
      run.close();
      try {
        await this.locks.release(lockName(run.targetId), run.lockToken);
      } catch (error) {
        this.logger.warn(
          `Entrega ${run.targetId}: trava não liberada (${describeError(error)}); vence sozinha.`,
        );
      }
    }
  }

  // ── Etapas ────────────────────────────────────────────────────────────────

  private async process(run: Run): Promise<PublishResult> {
    const target = await this.claim(run);
    if (!target) return 'ignored';
    this.startHeartbeat(run, target);
    await this.afterChange(target, 'PUBLISHING');

    const label = DESTINATION_LABELS[target.destination];
    const network = NETWORK_LABELS[target.network];

    // 1) Perfil: desconectado ou desligado depois de a publicação ser criada.
    const { profile } = target;
    if (profile.socialAccountId === null || profile.removedAt !== null) {
      return this.fail(run, target, {
        kind: 'AUTH',
        code: 'PROFILE_DISCONNECTED',
        message:
          `O perfil ${profile.name} foi desconectado antes do envio. ` +
          `Conecte a conta do ${network} de novo na aba Conexões e reenvie.`,
      });
    }
    if (!profile.enabled) {
      return this.fail(run, target, {
        kind: 'PERMISSION',
        code: 'PROFILE_DISABLED',
        message: `O perfil ${profile.name} foi desligado na aba Conexões antes do envio. Ligue o perfil e reenvie.`,
      });
    }

    // 2) Texto e opções efetivas (as do destino com as do perfil por cima). TEXTO PRÓPRIO DA ENTREGA (decisão P2,
    //    variação por perfil): com `textBody` preenchido, `{ textTitle, textBody }` substitui POR INTEIRO o texto
    //    do destino — inclusive a legenda sugerida do rascunho do TikTok. As opções continuam vindo do
    //    PublicationText e da entrega.
    const destinationText = await this.prisma.publicationText.findUnique({
      where: {
        publicationId_destination: { publicationId: target.publicationId, destination: target.destination },
      },
      select: { title: true, body: true, options: true },
    });
    const text =
      target.textBody !== null
        ? { title: target.textTitle, body: target.textBody, options: destinationText?.options ?? null }
        : destinationText;
    if (!text) {
      return this.fail(run, target, {
        kind: 'CONTENT',
        code: 'TEXT_MISSING',
        message: `Esta publicação está sem o texto do ${label}. Crie a publicação de novo.`,
      });
    }
    const resolved = resolveTargetOptions(
      target.destination,
      readState(text.options),
      readState(target.options),
    );
    if (!resolved.success) {
      const detail = resolved.issues[0]?.message;
      return this.fail(run, target, {
        kind: 'CONTENT',
        code: 'OPTIONS_INVALID',
        message: `As opções de publicação do ${label} são inválidas${detail ? `: ${detail}` : ''}.`,
      });
    }

    // 3) Vídeo.
    const media = await this.media.forPublishing(target.publication.mediaAssetId);
    if (!media) {
      // Arquivo removido para liberar espaço (decisão P6): motivo próprio, sem nova tentativa.
      if ((await this.media.unavailableReason(target.publication.mediaAssetId)) === 'PURGED') {
        return this.fail(run, target, MEDIA_PURGED_FAILURE);
      }
      return this.fail(run, target, {
        kind: 'CONTENT',
        code: 'MEDIA_UNAVAILABLE',
        message:
          'O vídeo desta publicação não está mais disponível. Envie o vídeo de novo e crie outra publicação.',
      });
    }

    // 4) Adaptador e credenciais. Conexão expirada, perfil sem acesso: AUTH (a conexão já foi marcada por quem
    //    descobriu). Falha passageira ao renovar o acesso segue a regra de nova tentativa.
    let adapter: PublishAdapter;
    let credentials: ProfileCredentials;
    try {
      adapter = this.adapters.get(target.destination);
      credentials = await this.credentials.getForProfile(target.profileId);
      // Permissão que a conta não concedeu no login (TikTok sem `video.upload`): pede reconexão sem chamar a rede.
      const missing = missingPublishScopeError(
        target.network,
        await this.credentials.grantedScopes(target.profileId),
      );
      if (missing) throw missing;
    } catch (error) {
      if (isScopeMissing(error)) await this.reportScopeMissing(run, target, error);
      return this.onFailure(run, target, error);
    }
    run.secrets.push(credentials.accessToken);

    // 5) Limites da plataforma — só antes de COMEÇAR um envio. Com estado gravado, o envio já começou na rede
    //    (e já ocupa a vaga que conferiu): segue direto para o adaptador, que retoma de onde parou.
    if (isEmptyState(run.state)) {
      const blocked = await this.reserveLimit(run, target);
      if (blocked) return blocked;
    }

    // 6) Envio. Uma recusa de token com renovação aceita pela rede ganha UMA nova chamada, sem contar tentativa.
    for (;;) {
      try {
        const outcome = await this.callAdapter(run, adapter, {
          target,
          credentials,
          media,
          text: { title: text.title, body: text.body },
          options: resolved.options,
        });
        return await this.onOutcome(run, target, outcome);
      } catch (error) {
        if (run.publishedOutcome) throw error;
        if (run.lost) return 'lost';
        if (this.stopping && run.controller.signal.aborted) return await this.release(run, target);
        if (run.timedOut) {
          return this.retryLater(run, target, {
            kind: 'TRANSIENT',
            code: 'CALL_TIMEOUT',
            message: `O envio para o ${label} demorou demais e foi interrompido.`,
          });
        }
        // O arquivo foi removido com o envio em andamento: não adianta tentar de novo.
        if (await this.mediaWasPurged(error, target.publication.mediaAssetId)) {
          return this.fail(run, target, MEDIA_PURGED_FAILURE);
        }
        if (isScopeMissing(error)) {
          await this.reportScopeMissing(run, target, error);
          return this.onFailure(run, target, error);
        }
        if (error instanceof ProviderError && error.kind === 'AUTH' && !run.authRetried) {
          run.authRetried = true;
          const reason = safeErrorMessage(error.message, run.secrets, '');
          const verdict = await this.credentials.reportAuthFailure(target.profileId, reason);
          if (verdict === 'RENEWED') {
            try {
              credentials = await this.credentials.getForProfile(target.profileId);
            } catch (inner) {
              return this.onFailure(run, target, inner);
            }
            run.secrets.push(credentials.accessToken);
            this.logger.warn(
              `Entrega ${target.id}: acesso renovado depois da recusa da rede; chamando de novo.`,
            );
            continue;
          }
        }
        return this.onFailure(run, target, error);
      }
    }
  }

  /**
   * A conta não concedeu a permissão exigida: a conexão passa a pedir reconexão (EXPIRED), sem tentar renovar o
   * token — a renovação devolve as mesmas permissões.
   */
  private async reportScopeMissing(run: Run, target: TargetRow, error: unknown): Promise<void> {
    const reason = safeErrorMessage(error instanceof Error ? error.message : '', run.secrets, '');
    await this.credentials.reportAuthFailure(target.profileId, reason, { renew: false });
  }

  /** QUEUED → PUBLISHING (condicional, só de área ativa) e leitura da entrega já sob a trava. */
  private async claim(run: Run): Promise<TargetRow | null> {
    const now = new Date();
    const leaseUntil = addSeconds(now, this.tuning.publishLeaseSeconds);
    const where = {
      id: run.targetId,
      status: 'QUEUED',
      publication: { workspace: { active: true } },
    } as const satisfies Prisma.PublicationTargetWhereInput;
    // `startedAt` só é gravado se estiver vazio: primeiro tenta como primeira vez; se não for, só assume.
    let { count } = await this.prisma.publicationTarget.updateMany({
      where: { ...where, startedAt: null },
      data: { status: 'PUBLISHING', dueAt: leaseUntil, startedAt: now },
    });
    if (count === 0) {
      ({ count } = await this.prisma.publicationTarget.updateMany({
        where,
        data: { status: 'PUBLISHING', dueAt: leaseUntil },
      }));
    }
    if (count === 0) return null;
    run.leaseUntil = leaseUntil;

    const target = await this.prisma.publicationTarget.findUnique({
      where: { id: run.targetId },
      select: targetSelect,
    });
    if (!target) return null;
    run.target = target;
    run.state = readState(target.platformState);
    return target;
  }

  /** Renova a trava e o prazo enquanto o envio anda; se perder um dos dois, interrompe o envio. */
  private startHeartbeat(run: Run, target: TargetRow): void {
    let beating = false;
    const beat = async (): Promise<void> => {
      if (beating || run.closed || run.lost || run.settling) return;
      beating = true;
      try {
        await this.renew(run, target);
      } finally {
        beating = false;
      }
    };
    run.heartbeat = setInterval(
      () => void beat(),
      Math.max(50, Math.round(this.tuning.heartbeatSeconds * 1000)),
    );
    run.heartbeat.unref();
  }

  private async renew(run: Run, target: TargetRow): Promise<void> {
    const lockTtlMs = this.lockTtlMs();
    try {
      if (await this.locks.extend(lockName(run.targetId), run.lockToken, lockTtlMs)) {
        run.lockValidUntil = Date.now() + lockTtlMs;
      } else {
        this.lose(run, 'a trava da entrega foi perdida');
        return;
      }
    } catch (error) {
      // Redis fora do ar: a trava ainda vale até o prazo que este processo conhece.
      if (Date.now() >= run.lockValidUntil) {
        this.lose(run, `a trava da entrega não pôde ser renovada (${describeError(error)})`);
        return;
      }
    }
    if (run.closed || run.lost || run.settling || !run.leaseUntil) return;

    const next = addSeconds(new Date(), this.tuning.publishLeaseSeconds);
    try {
      // Só troca o prazo que esta execução gravou: nunca passa por cima do resultado (que também mexe em dueAt).
      const { count } = await this.prisma.publicationTarget.updateMany({
        where: {
          id: target.id,
          workspaceId: target.workspaceId,
          status: 'PUBLISHING',
          dueAt: run.leaseUntil,
        },
        data: { dueAt: next },
      });
      if (count === 1) run.leaseUntil = next;
      else if (!run.closed && !run.settling) this.lose(run, 'o prazo venceu e a entrega voltou para a fila');
    } catch (error) {
      this.logger.warn(`Entrega ${target.id}: prazo não renovado (${describeError(error)}).`);
    }
  }

  private lose(run: Run, reason: string): void {
    if (run.lost || run.closed) return;
    run.lost = true;
    this.logger.warn(`Entrega ${run.targetId}: envio interrompido — ${reason}.`);
    run.controller.abort(new Error(reason));
  }

  /**
   * Confere os limites e, sem vaga, já muda a situação dentro da mesma transação (ver PublishLimitsService).
   * Devolve null quando há vaga.
   */
  private async reserveLimit(run: Run, target: TargetRow): Promise<PublishResult | null> {
    if (!this.limits.applies(target)) return null;
    const now = new Date();
    const waitingSince = (await this.readClock('limit', target.id)) ?? now;
    const verdict = await this.limits.reserve(target, now, async (tx, block) => {
      run.settling = true;
      const ceiling = this.tuning.maxLimitWaitSeconds;
      if (block.releaseAt.getTime() - waitingSince.getTime() > ceiling * 1000) {
        const failure: Failure = {
          kind: 'RATE_LIMIT',
          code: 'LIMIT_WAIT_EXCEEDED',
          message: `O ${block.rule} não liberou em ${formatDuration(ceiling)}. Reenvie mais tarde.`,
        };
        return { status: 'FAILED' as const, changed: await this.applyFailure(tx, run, target, failure, now) };
      }
      const changed = await this.apply(tx, run, target, {
        status: 'WAITING_LIMIT',
        dueAt: block.releaseAt,
        errorKind: 'RATE_LIMIT',
        errorCode: block.code,
        errorMessage: block.message,
      });
      return { status: 'WAITING_LIMIT' as const, changed };
    });
    if (verdict === null) return null;
    if (!verdict.changed) return 'lost';
    await this.afterChange(target, verdict.status);
    if (verdict.status === 'FAILED') {
      await this.clearClocks(target.id);
      return 'failed';
    }
    await this.startClock('limit', target.id, waitingSince);
    return 'waiting';
  }

  private async callAdapter(
    run: Run,
    adapter: PublishAdapter,
    call: {
      target: TargetRow;
      credentials: ProfileCredentials;
      media: PublishMedia;
      text: { title: string | null; body: string };
      options: DestinationOptions;
    },
  ): Promise<PublishOutcome> {
    const { signal } = run.controller;
    const { target } = call;
    const input: PublishInput = {
      destination: target.destination,
      credentials: call.credentials,
      media: call.media,
      text: call.text,
      options: call.options,
      state: run.state,
      saveState: async (state) => {
        if (run.closed || run.lost) throw new Error('Esta entrega não está mais com este processo.');
        const json = assertJsonObject(state);
        // Na hora e sem condição de situação: o que o adaptador fez na rede precisa ficar registrado.
        const { count } = await this.prisma.publicationTarget.updateMany({
          where: { id: target.id, workspaceId: target.workspaceId },
          data: { platformState: json as Prisma.InputJsonObject },
        });
        if (count === 0) throw new Error('A entrega não existe mais.');
        run.state = json;
      },
      signal,
    };

    if (signal.aborted) throw abortError(signal);
    const timer = setTimeout(
      () => {
        run.timedOut = true;
        run.controller.abort(new Error('Tempo de envio esgotado'));
      },
      Math.max(1, Math.round(this.tuning.callTimeoutSeconds * 1000)),
    );
    timer.unref();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    // Mesmo um adaptador que ignore o `signal` não segura o encerramento: a corrida termina pelo aviso.
    const pending = Promise.resolve().then(() => adapter.publish(input));
    pending.catch(() => undefined);
    aborted.catch(() => undefined);
    try {
      return await Promise.race([pending, aborted]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  // ── Resultados ────────────────────────────────────────────────────────────

  private async onOutcome(run: Run, target: TargetRow, outcome: PublishOutcome): Promise<PublishResult> {
    if (outcome.status === 'published') return this.complete(run, target, outcome);
    if (outcome.status === 'draft_sent') return this.completeDraft(run, target, outcome);
    if (outcome.status === 'pending') return this.keepPending(run, target, outcome);
    throw new Error('O adaptador devolveu um resultado desconhecido.');
  }

  private async complete(
    run: Run,
    target: TargetRow,
    outcome: Extract<PublishOutcome, { status: 'published' }>,
  ): Promise<PublishResult> {
    run.publishedOutcome = true;
    run.settling = true;
    const now = new Date();
    const externalId =
      typeof outcome.externalId === 'string' && outcome.externalId.length > 0
        ? outcome.externalId.slice(0, 255)
        : null;
    const permalink =
      typeof outcome.permalink === 'string' && outcome.permalink.length > 0
        ? outcome.permalink.slice(0, 2_000)
        : null;
    const data = {
      status: 'PUBLISHED',
      publishedAt: now,
      finishedAt: now,
      externalId,
      permalink,
      nextMetricsAt: addSeconds(now, this.tuning.firstMetricsDelaySeconds),
      errorKind: null,
      errorCode: null,
      errorMessage: null,
    } as const satisfies Prisma.PublicationTargetUpdateManyMutationInput;
    const entry = this.auditEntry(AUDIT_TARGET_PUBLISHED, target, {
      attempts: target.attempts,
      externalId,
      permalink,
    });

    const changed = await this.persistDelivered(run, target, data, entry);
    if (!changed) {
      this.logger.error(
        `Entrega ${target.id}: publicada na rede (${externalId ?? 'sem identificador'}), mas não estava mais ` +
          'PUBLISHING ao gravar. O estado do adaptador está guardado para a retomada.',
      );
      return 'lost';
    }
    await this.clearClocks(target.id);
    await this.afterChange(target, 'PUBLISHED');
    return 'published';
  }

  /**
   * TikTok (D15): o vídeo chegou como rascunho à caixa de entrada. DRAFT_SENT é final para a fila; `publishedAt`
   * fica nulo até o acompanhamento (coleta de métricas, por `nextMetricsAt`) ver o post público.
   */
  private async completeDraft(
    run: Run,
    target: TargetRow,
    outcome: Extract<PublishOutcome, { status: 'draft_sent' }>,
  ): Promise<PublishResult> {
    run.publishedOutcome = true;
    run.settling = true;
    const now = new Date();
    const externalId =
      typeof outcome.externalId === 'string' && outcome.externalId.length > 0
        ? outcome.externalId.slice(0, 255)
        : null;
    const data = {
      status: 'DRAFT_SENT',
      publishedAt: null,
      finishedAt: now,
      externalId,
      permalink: null,
      // Sem identificador não há o que acompanhar.
      nextMetricsAt: externalId ? addSeconds(now, this.tuning.firstDraftCheckSeconds) : null,
      errorKind: null,
      errorCode: null,
      errorMessage: null,
    } as const satisfies Prisma.PublicationTargetUpdateManyMutationInput;
    const entry = this.auditEntry(AUDIT_TARGET_DRAFT_SENT, target, {
      attempts: target.attempts,
      externalId,
    });
    const changed = await this.persistDelivered(run, target, data, entry);
    if (!changed) {
      this.logger.error(
        `Entrega ${target.id}: rascunho entregue na rede (${externalId ?? 'sem identificador'}), mas não estava ` +
          'mais PUBLISHING ao gravar. O estado do adaptador está guardado para a retomada.',
      );
      return 'lost';
    }
    await this.clearClocks(target.id);
    await this.afterChange(target, 'DRAFT_SENT');
    return 'draft';
  }

  /** O post (ou rascunho) já existe na rede: vale insistir um pouco para não deixar de registrá-lo. */
  private async persistDelivered(
    run: Run,
    target: TargetRow,
    data: Prisma.PublicationTargetUpdateManyMutationInput,
    entry: AuditEntry,
  ): Promise<boolean> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction((tx) => this.apply(tx, run, target, data, entry));
      } catch (error) {
        if (attempt >= 3) throw error;
        this.logger.warn(
          `Entrega ${target.id}: resultado ainda não gravado (${describeError(error)}); insistindo.`,
        );
        await sleep(300 * attempt);
      }
    }
  }

  /** A rede ainda processa: guarda o estado e marca a próxima conferência. Não conta tentativa. */
  private async keepPending(
    run: Run,
    target: TargetRow,
    outcome: Extract<PublishOutcome, { status: 'pending' }>,
  ): Promise<PublishResult> {
    const state = assertJsonObject(outcome.state);
    const now = new Date();
    const ceiling = this.tuning.maxProcessingSeconds;
    const since = await this.startClock('pending', target.id, now);
    if (now.getTime() - since.getTime() > ceiling * 1000) {
      return this.fail(
        run,
        target,
        {
          kind: 'UNKNOWN',
          code: 'PROCESSING_TIMEOUT',
          message:
            `O ${NETWORK_LABELS[target.network]} não concluiu o processamento do vídeo em ` +
            `${formatDuration(ceiling)}. Confira no perfil se o vídeo foi publicado antes de reenviar.`,
        },
        { platformState: state as Prisma.InputJsonObject },
      );
    }
    const wait = clampSeconds(
      outcome.checkAfterSeconds,
      this.tuning.pendingCheckMinSeconds,
      this.tuning.pendingCheckMaxSeconds,
      this.tuning.pendingCheckMinSeconds,
    );
    run.settling = true;
    const changed = await this.prisma.$transaction((tx) =>
      this.apply(tx, run, target, {
        platformState: state as Prisma.InputJsonObject,
        dueAt: addSeconds(now, wait),
      }),
    );
    if (!changed) return 'lost';
    run.state = state;
    return 'pending';
  }

  /**
   * O envio falhou porque o arquivo do vídeo foi removido? Vale o erro do acesso à mídia (mesmo embrulhado pelo
   * adaptador, em `cause`) e, na dúvida, o que o banco diz agora.
   */
  private async mediaWasPurged(error: unknown, mediaAssetId: string): Promise<boolean> {
    for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
      if (current instanceof MediaPurgedError) return true;
      if (typeof current !== 'object') break;
      if ((current as { code?: unknown }).code === MEDIA_PURGED_CODE) return true;
      current = (current as { cause?: unknown }).cause;
    }
    try {
      return (await this.media.unavailableReason(mediaAssetId)) === 'PURGED';
    } catch {
      return false;
    }
  }

  /** Classifica a falha: é o TIPO do erro que decide o que acontece com a entrega. */
  private async onFailure(run: Run, target: TargetRow, error: unknown): Promise<PublishResult> {
    if (!(error instanceof ProviderError)) {
      // Banco, armazenamento ou defeito: o detalhe fica no log; para o usuário, uma mensagem genérica.
      this.logger.error(
        `Entrega ${target.id} (${target.destination}): falha inesperada: ${describeError(error, run.secrets)}`,
        stackOf(error),
      );
      return this.retryLater(run, target, internalFailure(target));
    }
    this.logger.warn(`Entrega ${target.id} (${target.destination}): ${describeError(error, run.secrets)}`);
    const kind: ErrorKind = (ERROR_KINDS as readonly string[]).includes(error.kind) ? error.kind : 'UNKNOWN';
    if (kind === 'TRANSIENT') {
      return this.retryLater(run, target, { kind, code: error.code, message: error.message });
    }
    if (kind === 'RATE_LIMIT') return this.waitForRateLimit(run, target, error);
    return this.fail(run, target, { kind, code: error.code, message: error.message });
  }

  /** Falha passageira: nova tentativa com espera crescente; esgotadas as tentativas, FAILED. */
  private async retryLater(run: Run, target: TargetRow, failure: Failure): Promise<PublishResult> {
    const attempts = target.attempts + 1;
    const max = this.config.env.PUBLISH_MAX_ATTEMPTS;
    if (attempts >= max) {
      const suffix = max > 1 ? `Foram feitas ${attempts} tentativas.` : undefined;
      return this.fail(run, target, { ...failure, ...(suffix ? { suffix } : {}) }, { attempts });
    }
    run.settling = true;
    const now = new Date();
    const wait = retryDelaySeconds(attempts, this.tuning);
    const changed = await this.prisma.$transaction((tx) =>
      this.apply(tx, run, target, {
        status: 'SCHEDULED',
        attempts,
        dueAt: addSeconds(now, wait),
        errorKind: failure.kind,
        errorCode: safeErrorCode(failure.code),
        errorMessage: composeMessage(failure, run.secrets),
      }),
    );
    if (!changed) return 'lost';
    // A próxima tentativa recomeça a contagem do tempo de processamento na rede.
    await this.cache.del(clockKey('pending', target.id));
    await this.afterChange(target, 'SCHEDULED');
    return 'retry';
  }

  /** A rede acusou limite: espera o que ela pediu (ou o padrão), até o teto de espera total. */
  private async waitForRateLimit(run: Run, target: TargetRow, error: ProviderError): Promise<PublishResult> {
    const now = new Date();
    const wait = clampSeconds(
      error.retryAfterSeconds,
      this.tuning.rateLimitMinSeconds,
      this.tuning.rateLimitMaxSeconds,
      this.tuning.rateLimitDefaultSeconds,
    );
    const releaseAt = addSeconds(now, wait);
    const base = withPeriod(
      safeErrorMessage(
        error.message,
        run.secrets,
        `O ${NETWORK_LABELS[target.network]} limitou as publicações deste perfil.`,
      ),
    );
    const waitingSince = await this.startClock('limit', target.id, now);
    const ceiling = this.tuning.maxLimitWaitSeconds;
    if (releaseAt.getTime() - waitingSince.getTime() > ceiling * 1000) {
      return this.fail(run, target, {
        kind: 'RATE_LIMIT',
        code: 'LIMIT_WAIT_EXCEEDED',
        message: base,
        suffix: `O limite não liberou em ${formatDuration(ceiling)}. Reenvie mais tarde.`,
      });
    }
    run.settling = true;
    const changed = await this.prisma.$transaction((tx) =>
      this.apply(tx, run, target, {
        status: 'WAITING_LIMIT',
        dueAt: releaseAt,
        errorKind: 'RATE_LIMIT',
        errorCode: safeErrorCode(error.code) ?? 'RATE_LIMIT',
        errorMessage: composeMessage({
          kind: 'RATE_LIMIT',
          message: base,
          suffix: `Nova tentativa automática em ${formatAppDateTime(releaseAt)}.`,
        }),
      }),
    );
    if (!changed) return 'lost';
    // O tempo parado por limite não conta como tempo de processamento na rede.
    await this.cache.del(clockKey('pending', target.id));
    await this.afterChange(target, 'WAITING_LIMIT');
    return 'waiting';
  }

  /** Erro definitivo (ou tentativas esgotadas): FAILED com o motivo, auditado. */
  private async fail(
    run: Run,
    target: TargetRow,
    failure: Failure,
    extra: Prisma.PublicationTargetUpdateManyMutationInput = {},
  ): Promise<PublishResult> {
    run.settling = true;
    const now = new Date();
    const changed = await this.prisma.$transaction((tx) =>
      this.applyFailure(tx, run, target, failure, now, extra),
    );
    if (!changed) return 'lost';
    await this.clearClocks(target.id);
    await this.afterChange(target, 'FAILED');
    return 'failed';
  }

  private applyFailure(
    tx: TxClient,
    run: Run,
    target: TargetRow,
    failure: Failure,
    now: Date,
    extra: Prisma.PublicationTargetUpdateManyMutationInput = {},
  ): Promise<boolean> {
    const errorCode = safeErrorCode(failure.code);
    const errorMessage = composeMessage(failure, run.secrets);
    const attempts = typeof extra.attempts === 'number' ? extra.attempts : target.attempts;
    return this.apply(
      tx,
      run,
      target,
      { ...extra, status: 'FAILED', errorKind: failure.kind, errorCode, errorMessage, finishedAt: now },
      this.auditEntry(AUDIT_TARGET_FAILED, target, {
        attempts,
        errorKind: failure.kind,
        errorCode,
        reason: errorMessage,
      }),
    );
  }

  /** O processo está encerrando: devolve a entrega (segue PUBLISHING, com o prazo vencido) ao agendador. */
  private async release(run: Run, target: TargetRow): Promise<PublishResult> {
    run.settling = true;
    await this.prisma.publicationTarget.updateMany({
      where: { id: target.id, workspaceId: target.workspaceId, status: 'PUBLISHING' },
      data: { dueAt: new Date() },
    });
    return 'released';
  }

  /**
   * Mensagem que este processo não vai processar agora (está encerrando, ou a trava da entrega ainda está com a
   * execução anterior): se a entrega continua QUEUED, encurta o prazo da fila para o agendador publicar de novo
   * logo. Se já foi assumida por alguém (PUBLISHING) ou terminou, nada muda — era só uma mensagem repetida.
   */
  private async handBack(targetId: string, afterSeconds = 0): Promise<void> {
    try {
      await this.prisma.publicationTarget.updateMany({
        where: { id: targetId, status: 'QUEUED' },
        data: { dueAt: addSeconds(new Date(), afterSeconds) },
      });
    } catch {
      // Sem banco: o prazo da fila vence sozinho.
    }
  }

  /** Falha fora do caminho previsto (banco, armazenamento, defeito): passageira, com o detalhe só no log. */
  private async onUnexpected(run: Run, error: unknown): Promise<PublishResult> {
    const { target } = run;
    this.logger.error(
      `Entrega ${run.targetId}: falha inesperada: ${describeError(error, run.secrets)}`,
      stackOf(error),
    );
    // Sem a entrega em mãos, ou com o post já feito na rede: fica PUBLISHING e o agendador retoma pelo prazo
    // (o adaptador recebe o estado gravado e confere o que aconteceu).
    if (!target || run.lost || run.publishedOutcome) return 'deferred';
    try {
      return await this.retryLater(run, target, internalFailure(target));
    } catch (inner) {
      this.logger.error(
        `Entrega ${run.targetId}: nova tentativa não gravada (${describeError(inner)}); o prazo vence e o agendador retoma.`,
      );
      return 'deferred';
    }
  }

  // ── Gravação ──────────────────────────────────────────────────────────────

  /**
   * Transição condicional: só altera se a entrega ainda estiver PUBLISHING (e se esta execução não a perdeu).
   * `false` = perdeu a corrida; quem chamou larga a entrega. A auditoria entra na mesma transação.
   */
  private async apply(
    tx: TxClient,
    run: Run,
    target: TargetRow,
    data: Prisma.PublicationTargetUpdateManyMutationInput,
    audit?: AuditEntry,
  ): Promise<boolean> {
    if (run.lost) return false;
    const { count } = await tx.publicationTarget.updateMany({
      where: { id: target.id, workspaceId: target.workspaceId, status: 'PUBLISHING' },
      data,
    });
    if (count === 0) {
      this.logger.warn(
        `Entrega ${target.id}: não estava mais PUBLISHING ao gravar o resultado; nada foi alterado.`,
      );
      return false;
    }
    if (audit) await this.audit.record(audit, tx);
    return true;
  }

  /** Depois de uma mudança confirmada: avisa a tela e recalcula a publicação. Nunca lança. */
  private async afterChange(target: TargetRow, status: TargetStatus): Promise<void> {
    await this.state.notifyTarget({
      id: target.id,
      workspaceId: target.workspaceId,
      publicationId: target.publicationId,
      profileId: target.profileId,
      destination: target.destination,
      status,
    });
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.state.recompute(target.publicationId);
        return;
      } catch (error) {
        if (attempt >= 3) {
          this.logger.error(
            `Publicação ${target.publicationId}: situação geral não recalculada: ${describeError(error)}`,
          );
          return;
        }
        await sleep(200 * attempt);
      }
    }
  }

  private auditEntry(action: string, target: TargetRow, meta: Record<string, unknown>): AuditEntry {
    return {
      action,
      userId: null,
      workspaceId: target.workspaceId,
      entity: 'publication_target',
      entityId: target.id,
      meta: {
        publicationId: target.publicationId,
        profileId: target.profileId,
        destination: target.destination,
        network: target.network,
        ...meta,
      },
    };
  }

  // ── Relógios dos tetos ────────────────────────────────────────────────────
  // Desde quando a entrega espera por limite ("limit") ou a rede processa o vídeo ("pending"). Não há coluna para
  // isso, então ficam no Redis (melhor esforço: se a chave se perder, a contagem recomeça). São lidos e gravados
  // sob a trava da entrega e apagados quando ela termina.

  private async readClock(kind: ClockKind, targetId: string): Promise<Date | null> {
    const value = await this.cache.getJson<number>(clockKey(kind, targetId));
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value) : null;
  }

  /** Devolve o início já marcado ou marca `now` como início. */
  private async startClock(kind: ClockKind, targetId: string, now: Date): Promise<Date> {
    const existing = await this.readClock(kind, targetId);
    if (existing) return existing;
    const ceiling = kind === 'limit' ? this.tuning.maxLimitWaitSeconds : this.tuning.maxProcessingSeconds;
    await this.cache.setJson(clockKey(kind, targetId), now.getTime(), Math.max(60, Math.ceil(ceiling * 2)));
    return now;
  }

  private async clearClocks(targetId: string): Promise<void> {
    await this.cache.del(clockKey('limit', targetId), clockKey('pending', targetId));
  }

  private lockTtlMs(): number {
    return Math.max(1_000, Math.round(this.tuning.lockTtlSeconds * 1000));
  }
}

type ClockKind = 'limit' | 'pending';

function clockKey(kind: ClockKind, targetId: string): string {
  return `publishing:${kind}-since:${targetId}`;
}

function lockName(targetId: string): string {
  return `publish:target:${targetId}`;
}

function internalFailure(target: Pick<TargetRow, 'destination'>): Failure {
  return {
    kind: 'TRANSIENT',
    code: 'INTERNAL',
    message: `Não foi possível concluir o envio para o ${DESTINATION_LABELS[target.destination]} por uma falha interna.`,
  };
}

/** Motivo final: a mensagem (limpa e cortada) mais a frase complementar, dentro do limite de tamanho. */
function composeMessage(failure: Failure, secrets: readonly string[] = []): string {
  const base = safeErrorMessage(failure.message, secrets);
  if (!failure.suffix) return base;
  const room = ERROR_MESSAGE_MAX - failure.suffix.length - 1;
  const head = base.length > room ? `${base.slice(0, Math.max(0, room - 1)).trimEnd()}…` : withPeriod(base);
  return `${head} ${failure.suffix}`;
}

function withPeriod(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('Envio interrompido');
}

/** Pilha sem a primeira linha (que repete a mensagem e poderia trazer o que foi tirado dela). */
function stackOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  return error.stack.split('\n').slice(1).join('\n') || undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
