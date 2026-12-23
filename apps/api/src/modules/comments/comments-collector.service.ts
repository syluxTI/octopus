import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { supportsComments } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CommentsCollectMessage } from '../../infra/amqp/messages.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import { hasCommentScopes } from '../../providers/comments/comment-scopes.js';
import { CommentAdapters, type NetworkComment } from '../../providers/comments/comment.types.js';
import { isPostNotFound } from '../../providers/metrics/metrics-common.js';
import { ProviderError } from '../../providers/provider.types.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { ProfileCredentialsService } from '../connections/profile-credentials.service.js';
import { addSeconds, describeError } from '../publishing/publishing.utils.js';
import { AiFailure } from '../texts/adapt-reply.js';
import { CommentSuggestionService } from './comment-suggestion.service.js';
import { collectWindowStart } from './comments-eligibility.js';
import { CommentsNotifierService } from './comments-notifier.service.js';
import { CommentsTuning } from './comments.tuning.js';
import { findBlockedTerm } from './comments.utils.js';

/**
 * O que aconteceu com uma mensagem de `comentarios.coletar`:
 *   collected     comentários lidos (e gravados os novos)
 *   skipped       área desativada ou com a coleta desligada, ou perfil desconectado: nada lido
 *   unauthorized  a conexão não concedeu a permissão de comentários: nada lido
 *   stopped       a entrega saiu da janela de coleta, não tem post identificado ou o post não existe mais
 *   failed        a rede recusou a leitura (token, permissão, limite, instabilidade...): registrado; a entrega
 *                 volta no próximo horário
 *   ignored       mensagem repetida ou atrasada (entrega inexistente, não publicada ou já sendo coletada)
 *   deferred      não deu para agir (banco ou Redis fora do ar): o prazo da fila vence e o agendador recoloca
 */
export type CommentsCollectResult =
  'collected' | 'skipped' | 'unauthorized' | 'stopped' | 'failed' | 'ignored' | 'deferred';

const targetSelect = {
  id: true,
  workspaceId: true,
  profileId: true,
  destination: true,
  network: true,
  status: true,
  externalId: true,
  publishedAt: true,
  textBody: true,
  publication: {
    select: { baseText: true, workspace: { select: { active: true, commentSettings: true } } },
  },
  profile: {
    select: {
      name: true,
      username: true,
      status: true,
      removedAt: true,
      socialAccount: { select: { status: true, scopes: true } },
    },
  },
} as const satisfies Prisma.PublicationTargetSelect;
type TargetRow = Prisma.PublicationTargetGetPayload<{ select: typeof targetSelect }>;

/**
 * CONSUMIDOR DE `comentarios.coletar` (Onda 6) — lê os comentários de PRIMEIRO NÍVEL de uma entrega publicada e
 * grava os novos. Só existe com COMMENTS_ENABLED e só consome no papel de worker.
 *
 *  - IDEMPOTENTE: cada comentário é único por rede + id externo (`createMany` com `skipDuplicates`); coletar de
 *    novo não duplica nem mexe no que já foi gravado (situação, sugestão, resposta). Uma coleta por vez para a
 *    mesma entrega (trava distribuída).
 *  - Lê até `maxPagesPerCollect` páginas, das mais recentes para as mais antigas, e para antes quando uma página
 *    inteira já é conhecida.
 *  - LISTA DE BLOQUEIO: comentário com um termo de `CommentSettings.blocklist` (sem diferenciar maiúsculas e
 *    acentos) nasce BLOCKED, com `blockedTerm`, e NÃO vai para a IA.
 *  - SUGESTÃO AUTOMÁTICA: com `autoSuggest` e chave de IA, pede a sugestão dos comentários NEW desta entrega
 *    (até `maxSuggestionsPerCollect` por coleta) → SUGGESTED. Falha da IA não é erro da coleta: o comentário
 *    continua NEW e a pessoa pode pedir a sugestão na tela. NADA é respondido aqui (decisão P3).
 *  - Ao final grava `commentsAt`, o próximo `nextCommentsAt` (COMMENTS_POLL_MINUTES; null fora da janela) e
 *    `CommentSettings.lastSyncAt`, e avisa a tela com `comment.updated` a cada comentário novo ou sugerido.
 *
 * ERROS DA REDE NÃO DERRUBAM NADA: a situação da entrega e a da conexão não mudam (quem cuida de token vencido
 * é a publicação e a conferência das conexões). Token recusado ou permissão negada ficam no log e a entrega
 * volta no próximo horário; limite da rede adia pelo prazo informado; post apagado encerra a coleta da entrega.
 * O handler nunca lança.
 */
@Injectable()
export class CommentsCollectorService implements OnModuleInit {
  private readonly logger = new Logger(CommentsCollectorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly locks: LockService,
    private readonly consumers: ConsumerRegistry,
    private readonly adapters: CommentAdapters,
    private readonly credentials: ProfileCredentialsService,
    private readonly suggestions: CommentSuggestionService,
    private readonly notifier: CommentsNotifierService,
    private readonly tuning: CommentsTuning,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.COMMENTS_ENABLED) return;
    this.consumers.register(
      QUEUES.COMMENTS_COLLECT,
      async (message) => {
        await this.handle(message);
      },
      { concurrency: this.config.env.COMMENTS_CONCURRENCY },
    );
  }

  /** Processa uma mensagem. Nunca lança. */
  async handle(message: CommentsCollectMessage): Promise<CommentsCollectResult> {
    try {
      const result = await this.locks.withLock(
        `comments:collect:${message.targetId}`,
        this.tuning.collectLockSeconds * 1000,
        () => this.collect(message.targetId),
        { autoExtend: true },
      );
      return result ?? 'ignored';
    } catch (error) {
      this.logger.error(
        `Coleta de comentários (entrega ${message.targetId}) não concluída: ${describeError(error)}`,
      );
      return 'deferred';
    }
  }

  private async collect(targetId: string): Promise<CommentsCollectResult> {
    const target = await this.prisma.publicationTarget.findUnique({
      where: { id: targetId },
      select: targetSelect,
    });
    if (!target || target.status !== 'PUBLISHED' || !supportsComments(target.network)) return 'ignored';
    const { network } = target;

    const now = this.tuning.now();
    const { externalId, publishedAt } = target;
    const windowStart = collectWindowStart(now, this.config.env.COMMENTS_COLLECT_DAYS);
    if (!externalId || !publishedAt || publishedAt < windowStart) {
      await this.schedule(target, null);
      return 'stopped';
    }

    // Condições que podem mudar (área, preferências, conexão): a entrega fica vencida e o agendador só volta a
    // enfileirá-la quando a condição valer de novo.
    const { workspace } = target.publication;
    const settings = workspace.commentSettings;
    const account = target.profile.socialAccount;
    if (!workspace.active || !settings?.enabled) {
      await this.schedule(target, now);
      return 'skipped';
    }
    if (
      target.profile.removedAt !== null ||
      target.profile.status !== 'ACTIVE' ||
      account?.status !== 'ACTIVE'
    ) {
      await this.schedule(target, now);
      return 'skipped';
    }
    if (!hasCommentScopes(network, account.scopes)) {
      await this.schedule(target, now);
      return 'unauthorized';
    }

    const regular = addSeconds(now, this.config.env.COMMENTS_POLL_MINUTES * 60);
    const created: { id: string }[] = [];
    try {
      const adapter = this.adapters.get(network);
      const credentials = await this.credentials.getForProfile(target.profileId);
      let cursor: string | null = null;
      for (let page = 0; page < Math.max(1, this.tuning.maxPagesPerCollect); page += 1) {
        const result = await adapter.listComments({
          destination: target.destination,
          credentials,
          postExternalId: externalId,
          profileUsername: target.profile.username,
          cursor,
        });
        const fresh = await this.store(target, result.comments, settings.blocklist);
        created.push(...fresh);
        cursor = result.nextCursor;
        // Página sem nada novo: o que vem depois (mais antigo) já foi lido em coletas anteriores.
        if (cursor === null || (fresh.length === 0 && result.comments.length > 0)) break;
      }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      if (isPostNotFound(error)) {
        this.logger.log(
          `Entrega ${target.id}: o post não existe mais na rede; a coleta de comentários acabou.`,
        );
        await this.schedule(target, null);
        return 'stopped';
      }
      this.logger.warn(`Comentários da entrega ${target.id} (${network}) não lidos: ${describeError(error)}`);
      const wait =
        error.kind === 'RATE_LIMIT'
          ? Math.max(error.retryAfterSeconds ?? this.tuning.rateLimitDefaultSeconds, 60)
          : 0;
      const retryAt = wait > 0 ? addSeconds(now, wait) : regular;
      await this.schedule(target, retryAt > regular ? retryAt : regular);
      // O que já foi gravado antes da falha continua valendo (e é avisado).
      await this.announce(target.workspaceId, created);
      return 'failed';
    }

    await this.announce(target.workspaceId, created);
    if (settings.autoSuggest && this.suggestions.available) {
      await this.suggestPending(target, settings.tone, now);
    }

    await this.prisma.$transaction([
      this.prisma.publicationTarget.updateMany({
        where: { id: target.id, workspaceId: target.workspaceId, status: 'PUBLISHED' },
        data: { commentsAt: now, nextCommentsAt: regular },
      }),
      this.prisma.commentSettings.updateMany({
        where: { workspaceId: target.workspaceId },
        data: { lastSyncAt: now },
      }),
    ]);
    return 'collected';
  }

  /** Grava os comentários que ainda não existem (único por rede + id externo) e devolve os criados. */
  private async store(
    target: TargetRow,
    comments: readonly NetworkComment[],
    blocklist: readonly string[],
  ): Promise<{ id: string }[]> {
    if (comments.length === 0) return [];
    // A rede pode repetir um comentário entre páginas: fica o primeiro.
    const unique = [...new Map(comments.map((comment) => [comment.externalId, comment])).values()];
    return this.prisma.comment.createManyAndReturn({
      data: unique.map((comment) => {
        const blockedTerm = findBlockedTerm(comment.text, blocklist);
        return {
          workspaceId: target.workspaceId,
          targetId: target.id,
          profileId: target.profileId,
          network: target.network,
          destination: target.destination,
          externalId: comment.externalId,
          authorName: comment.authorName,
          authorExternalId: comment.authorExternalId,
          authorAvatarUrl: comment.authorAvatarUrl,
          text: comment.text,
          postedAt: comment.postedAt,
          status: blockedTerm === null ? ('NEW' as const) : ('BLOCKED' as const),
          blockedTerm,
        };
      }),
      skipDuplicates: true,
      select: { id: true },
    });
  }

  private async announce(workspaceId: string, created: readonly { id: string }[]): Promise<void> {
    if (created.length === 0) return;
    const rows = await this.prisma.comment.findMany({
      where: { workspaceId, id: { in: created.map((row) => row.id) } },
      select: { id: true, status: true },
    });
    for (const row of rows) await this.notifier.updated(workspaceId, row.id, row.status);
  }

  /** Pede à IA a sugestão dos comentários NEW (sem sugestão) desta entrega. Falha da IA interrompe sem erro. */
  private async suggestPending(target: TargetRow, tone: string, now: Date): Promise<void> {
    const pending = await this.prisma.comment.findMany({
      where: {
        workspaceId: target.workspaceId,
        targetId: target.id,
        status: 'NEW',
        suggestion: null,
        createdAt: { gte: addSeconds(new Date(), -this.tuning.suggestLookbackSeconds) },
      },
      orderBy: [{ postedAt: 'desc' }, { id: 'asc' }],
      take: Math.max(1, this.tuning.maxSuggestionsPerCollect),
      select: { id: true, authorName: true, text: true },
    });
    for (const comment of pending) {
      let suggestion: { text: string; model: string };
      try {
        suggestion = await this.suggestions.suggest({
          network: target.network,
          profileName: target.profile.name,
          publicationText: target.textBody ?? target.publication.baseText,
          tone,
          authorName: comment.authorName,
          commentText: comment.text,
        });
      } catch (error) {
        if (!(error instanceof AiFailure)) throw error;
        // Recusa ou resposta inaproveitável é do comentário: segue para o próximo. O resto (chave, limite,
        // instabilidade) valeria para todos: para por aqui e tenta de novo na próxima coleta.
        if (['refusal', 'invalid_output', 'max_tokens', 'unexpected_stop'].includes(error.reason)) continue;
        return;
      }
      // Só se continuar NEW: a pessoa pode ter respondido ou ignorado enquanto a IA escrevia.
      const { count } = await this.prisma.comment.updateMany({
        where: { id: comment.id, workspaceId: target.workspaceId, status: 'NEW' },
        data: {
          status: 'SUGGESTED',
          suggestion: suggestion.text,
          suggestionModel: suggestion.model,
          suggestedAt: now,
        },
      });
      if (count > 0) await this.notifier.updated(target.workspaceId, comment.id, 'SUGGESTED');
    }
  }

  /** Grava só o próximo horário da coleta (null = não coletar mais). A situação da entrega não muda aqui. */
  private async schedule(target: TargetRow, next: Date | null): Promise<void> {
    await this.prisma.publicationTarget.updateMany({
      where: { id: target.id, workspaceId: target.workspaceId, status: 'PUBLISHED' },
      data: { nextCommentsAt: next },
    });
  }
}
