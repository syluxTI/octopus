import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { NETWORK_LABELS, supportsComments } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CommentsReplyMessage } from '../../infra/amqp/messages.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import { hasCommentScopes } from '../../providers/comments/comment-scopes.js';
import { CommentAdapters, type ReplyCommentInput } from '../../providers/comments/comment.types.js';
import { ProviderError } from '../../providers/provider.types.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { ProfileCredentialsService } from '../connections/profile-credentials.service.js';
import { describeError, ERROR_MESSAGE_MAX, safeErrorMessage } from '../publishing/publishing.utils.js';
import { CommentsNotifierService } from './comments-notifier.service.js';
import { CommentsTuning } from './comments.tuning.js';

/**
 * O que aconteceu com uma mensagem de `comentarios.responder`:
 *   replied   a resposta está na rede (enviada agora, ou encontrada lá de uma tentativa anterior): REPLIED
 *   retry     falha passageira: o comentário continua SENDING e o agendador recoloca na fila depois da espera
 *   failed    erro definitivo, ou o teto de tentativas: FAILED com o motivo (a pessoa pode aprovar de novo)
 *   ignored   mensagem repetida ou atrasada (comentário inexistente, fora de SENDING, já respondido ou sendo
 *             enviado por outro consumidor)
 *   deferred  não deu para agir (banco ou Redis fora do ar): fica SENDING e o agendador recoloca
 */
export type CommentReplyResult = 'replied' | 'retry' | 'failed' | 'ignored' | 'deferred';

const replySelect = {
  id: true,
  workspaceId: true,
  profileId: true,
  network: true,
  externalId: true,
  status: true,
  replyText: true,
  replyExternalId: true,
  attempts: true,
  target: { select: { externalId: true } },
  profile: {
    select: {
      username: true,
      status: true,
      removedAt: true,
      socialAccount: { select: { status: true, scopes: true } },
    },
  },
} as const satisfies Prisma.CommentSelect;
type ReplyRow = Prisma.CommentGetPayload<{ select: typeof replySelect }>;

/**
 * CONSUMIDOR DE `comentarios.responder` (Onda 6) — publica na rede a resposta que UMA PESSOA aprovou em
 * `POST /comments/:id/reply`. Nada chega a esta fila sem aprovação (decisão P3).
 *
 * NUNCA PUBLICA A MESMA RESPOSTA DUAS VEZES:
 *  1. Só age se o comentário está SENDING e sem `replyExternalId`; relê o banco a cada mensagem.
 *  2. Um envio por vez por comentário (trava distribuída): mensagem repetida enquanto a primeira ainda está na
 *     rede é ignorada.
 *  3. Antes de chamar a rede, conta a tentativa (`attempts + 1`, condicional ao valor lido). Se ao chegar aqui
 *     `attempts` já era maior que zero, uma tentativa anterior começou e não gravou o resultado (o processo caiu,
 *     a rede não respondeu a tempo): ANTES de reenviar, confere na rede se a resposta já está lá (`findReply`:
 *     resposta do próprio perfil com o mesmo texto) e, se estiver, só grava o identificador. É o mesmo cuidado
 *     que os adaptadores de publicação têm com `platformState`.
 *     Se a conferência falhar por um motivo que não é passageiro (a rede não deixa listar as respostas), o envio
 *     segue: o risco de repetir é menor que o de nunca responder. Falha passageira na conferência = nova tentativa.
 *
 * ERROS:
 *   TRANSIENT, e RATE_LIMIT com espera curta   continua SENDING, com o motivo; o agendador recoloca na fila com
 *                                              espera crescente, até `replyMaxAttempts`
 *   demais (AUTH, PERMISSION, CONTENT, UNKNOWN, limite com espera longa, teto de tentativas)
 *                                              FAILED com `errorMessage` legível, sem tokens
 * A situação da conexão não é alterada aqui. O handler nunca lança.
 */
@Injectable()
export class CommentReplyWorkerService implements OnModuleInit {
  private readonly logger = new Logger(CommentReplyWorkerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly locks: LockService,
    private readonly consumers: ConsumerRegistry,
    private readonly adapters: CommentAdapters,
    private readonly credentials: ProfileCredentialsService,
    private readonly notifier: CommentsNotifierService,
    private readonly tuning: CommentsTuning,
  ) {}

  onModuleInit(): void {
    if (!this.config.env.COMMENTS_ENABLED) return;
    this.consumers.register(
      QUEUES.COMMENTS_REPLY,
      async (message) => {
        await this.handle(message);
      },
      { concurrency: this.config.env.COMMENTS_CONCURRENCY },
    );
  }

  /** Processa uma mensagem. Nunca lança. */
  async handle(message: CommentsReplyMessage): Promise<CommentReplyResult> {
    try {
      const result = await this.locks.withLock(
        `comments:reply:${message.commentId}`,
        this.tuning.replyLockSeconds * 1000,
        () => this.send(message.commentId),
        { autoExtend: true },
      );
      return result ?? 'ignored';
    } catch (error) {
      this.logger.error(`Resposta ao comentário ${message.commentId} não concluída: ${describeError(error)}`);
      return 'deferred';
    }
  }

  private async send(commentId: string): Promise<CommentReplyResult> {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId }, select: replySelect });
    if (!comment || comment.status !== 'SENDING' || comment.replyExternalId !== null) return 'ignored';

    const { network } = comment;
    const label = NETWORK_LABELS[network];
    const text = comment.replyText?.trim() ?? '';
    const postExternalId = comment.target.externalId;
    if (!supportsComments(network) || text === '' || !postExternalId) {
      return this.fail(comment, 'A resposta não pôde ser enviada: faltam dados da publicação ou o texto.');
    }
    const account = comment.profile.socialAccount;
    if (comment.profile.removedAt !== null || account === null) {
      return this.fail(comment, `Este perfil não está mais conectado ao ${label}. Conecte a conta de novo.`);
    }
    if (!hasCommentScopes(network, account.scopes)) {
      return this.fail(
        comment,
        `A conexão com o ${label} não tem a permissão de comentários. Reconecte a conta para responder.`,
      );
    }

    // Conta a tentativa ANTES de falar com a rede, condicional ao valor lido: mensagem repetida não passa daqui.
    const previousAttempts = comment.attempts;
    const claimed = await this.prisma.comment.updateMany({
      where: {
        id: comment.id,
        workspaceId: comment.workspaceId,
        status: 'SENDING',
        replyExternalId: null,
        attempts: previousAttempts,
      },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return 'ignored';
    const attempts = previousAttempts + 1;

    let replyExternalId: string;
    try {
      const adapter = this.adapters.get(network);
      const credentials = await this.credentials.getForProfile(comment.profileId);
      const input: ReplyCommentInput = {
        credentials,
        postExternalId,
        commentExternalId: comment.externalId,
        text,
        profileUsername: comment.profile.username,
      };
      let found: { externalId: string } | null = null;
      if (previousAttempts > 0) {
        try {
          found = await adapter.findReply(input);
        } catch (error) {
          if (!(error instanceof ProviderError) || this.isPassing(error) || error.kind === 'AUTH')
            throw error;
          this.logger.warn(
            `Comentário ${comment.id}: não foi possível conferir as respostas já publicadas ` +
              `(${describeError(error)}); o envio segue.`,
          );
        }
      }
      replyExternalId = (found ?? (await adapter.replyToComment(input))).externalId;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return this.onNetworkError(comment, error, attempts);
    }

    const { count } = await this.prisma.comment.updateMany({
      where: { id: comment.id, workspaceId: comment.workspaceId, status: 'SENDING' },
      data: {
        status: 'REPLIED',
        replyExternalId: replyExternalId.slice(0, 500),
        repliedAt: new Date(),
        errorMessage: null,
      },
    });
    if (count > 0) await this.notifier.updated(comment.workspaceId, comment.id, 'REPLIED');
    return 'replied';
  }

  /** Falha que pode passar sozinha em pouco tempo. */
  private isPassing(error: ProviderError): boolean {
    if (error.kind === 'TRANSIENT') return true;
    return (
      error.kind === 'RATE_LIMIT' &&
      (error.retryAfterSeconds ?? this.tuning.replyRetryBaseSeconds) <= this.tuning.replyRetryMaxSeconds
    );
  }

  private async onNetworkError(
    comment: ReplyRow,
    error: ProviderError,
    attempts: number,
  ): Promise<CommentReplyResult> {
    const reason = safeErrorMessage(error.message);
    this.logger.warn(
      `Resposta ao comentário ${comment.id} (${comment.network}), tentativa ${attempts}: ${describeError(error)}`,
    );
    if (!this.isPassing(error)) return this.fail(comment, reason);
    if (attempts >= this.tuning.replyMaxAttempts) {
      return this.fail(comment, `A resposta não foi enviada depois de ${attempts} tentativas. ${reason}`);
    }
    // Continua SENDING: o agendador recoloca na fila depois da espera (contada desta gravação).
    await this.prisma.comment.updateMany({
      where: { id: comment.id, workspaceId: comment.workspaceId, status: 'SENDING' },
      data: { errorMessage: reason.slice(0, ERROR_MESSAGE_MAX) },
    });
    return 'retry';
  }

  private async fail(comment: ReplyRow, message: string): Promise<CommentReplyResult> {
    const { count } = await this.prisma.comment.updateMany({
      where: { id: comment.id, workspaceId: comment.workspaceId, status: 'SENDING' },
      data: { status: 'FAILED', errorMessage: message.slice(0, ERROR_MESSAGE_MAX) },
    });
    if (count > 0) await this.notifier.updated(comment.workspaceId, comment.id, 'FAILED');
    return 'failed';
  }
}
