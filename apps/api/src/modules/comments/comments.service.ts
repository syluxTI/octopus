import { Injectable, Logger } from '@nestjs/common';
import {
  appDayRange,
  buildPaginated,
  COMMENT_NETWORKS,
  COMMENT_PENDING_STATUSES,
  COMMENT_STATUSES,
  type Comment,
  type CommentListQuery,
  type CommentListResponse,
  type CommentSettings,
  type CommentStatus,
  type CommentSummary,
  type CommentSyncResponse,
  type ReplyCommentRequest,
  type UpdateCommentSettingsRequest,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RateCounterService } from '../../infra/redis/rate-counter.service.js';
import { hasCommentScopes } from '../../providers/comments/comment-scopes.js';
import { AuditService } from '../audit/audit.service.js';
import { describeError } from '../publishing/publishing.utils.js';
import { AiFailure } from '../texts/adapt-reply.js';
import { CommentSuggestionService } from './comment-suggestion.service.js';
import {
  commentProfileSelect,
  commentViewSelect,
  toCommentDto,
  toCommentProfileDto,
  toCommentSettingsDto,
} from './comment-view.js';
import { CommentsDispatcherService } from './comments-dispatcher.service.js';
import { collectableTargetsWhere } from './comments-eligibility.js';
import { CommentsNotifierService } from './comments-notifier.service.js';
import { CommentsTuning } from './comments.tuning.js';
import { cleanBlocklist } from './comments.utils.js';

/** Pedidos de coleta imediata por área, por janela. */
export const SYNC_RATE_LIMIT = 6;
/** Sugestões pedidas por usuário, por janela (protege a cota da conta de IA). */
export const SUGGEST_RATE_LIMIT = 30;
export const COMMENTS_RATE_WINDOW_SECONDS = 60;

export const AUDIT_COMMENT_REPLY_APPROVED = 'comment.reply_approved';
export const AUDIT_COMMENT_IGNORED = 'comment.ignored';
export const AUDIT_COMMENT_RESTORED = 'comment.restored';
export const AUDIT_COMMENT_SETTINGS_UPDATED = 'comment.settings_updated';

/** Situações de onde se pode aprovar uma resposta, ignorar e restaurar (contrato). */
const REPLYABLE: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'BLOCKED', 'FAILED'];
const IGNORABLE: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'BLOCKED', 'FAILED'];
const RESTORABLE: readonly CommentStatus[] = ['IGNORED', 'BLOCKED', 'FAILED'];
const NOT_SUGGESTABLE: readonly CommentStatus[] = ['SENDING', 'REPLIED'];

const actionSelect = {
  id: true,
  workspaceId: true,
  targetId: true,
  network: true,
  status: true,
  suggestion: true,
  authorName: true,
  text: true,
  target: { select: { textBody: true, publication: { select: { baseText: true } } } },
  profile: {
    select: { name: true, removedAt: true, socialAccount: { select: { scopes: true } } },
  },
} as const satisfies Prisma.CommentSelect;
type ActionRow = Prisma.CommentGetPayload<{ select: typeof actionSelect }>;

/**
 * COMENTÁRIOS (Onda 6) — contrato em packages/shared/src/contracts/comments.ts. Toda consulta é da área de
 * trabalho ativa. NADA é respondido automaticamente: a resposta só sai por `reply`, com o texto que a pessoa
 * aprovou, e o envio acontece no worker (`CommentReplyWorkerService`).
 */
@Injectable()
export class CommentsService {
  private readonly logger = new Logger(CommentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly amqp: AmqpService,
    private readonly rate: RateCounterService,
    private readonly audit: AuditService,
    private readonly suggestions: CommentSuggestionService,
    private readonly dispatcher: CommentsDispatcherService,
    private readonly notifier: CommentsNotifierService,
    private readonly tuning: CommentsTuning,
  ) {}

  // ── Leitura ───────────────────────────────────────────────────────────────
  /** Mais recentes primeiro (pela data do comentário na rede). */
  async list(auth: AuthContext, query: CommentListQuery): Promise<CommentListResponse> {
    const postedAt: Prisma.DateTimeFilter = {};
    if (query.from) postedAt.gte = appDayRange(query.from).start;
    if (query.to) postedAt.lt = appDayRange(query.to).end;

    const where: Prisma.CommentWhereInput = {
      workspaceId: auth.workspace.id,
      ...(query.status === undefined
        ? {}
        : query.status === 'PENDING'
          ? { status: { in: [...COMMENT_PENDING_STATUSES] } }
          : { status: query.status }),
      ...(query.network ? { network: query.network } : {}),
      ...(query.profileId ? { profileId: query.profileId } : {}),
      ...(query.publicationId ? { target: { publicationId: query.publicationId } } : {}),
      ...(query.from || query.to ? { postedAt } : {}),
      ...(query.search
        ? {
            OR: [
              { text: { contains: query.search, mode: 'insensitive' } },
              { authorName: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.comment.count({ where }),
      this.prisma.comment.findMany({
        where,
        orderBy: [{ postedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: commentViewSelect,
      }),
    ]);
    return buildPaginated(rows.map(toCommentDto), total, query.page, query.pageSize);
  }

  async summary(auth: AuthContext): Promise<CommentSummary> {
    const workspaceId = auth.workspace.id;
    const [groups, settings, profiles] = await Promise.all([
      this.prisma.comment.groupBy({ by: ['status'], where: { workspaceId }, _count: { _all: true } }),
      this.prisma.commentSettings.findUnique({ where: { workspaceId }, select: { lastSyncAt: true } }),
      // Perfis CONECTADOS de rede com comentários; os sem a permissão saem na resposta.
      this.prisma.profile.findMany({
        where: {
          workspaceId,
          removedAt: null,
          network: { in: [...COMMENT_NETWORKS] },
          socialAccountId: { not: null },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { ...commentProfileSelect, socialAccount: { select: { scopes: true } } },
      }),
    ]);
    const byStatus = Object.fromEntries(COMMENT_STATUSES.map((status) => [status, 0])) as Record<
      CommentStatus,
      number
    >;
    for (const group of groups) byStatus[group.status] = group._count._all;
    return {
      pending: COMMENT_PENDING_STATUSES.reduce((sum, status) => sum + byStatus[status], 0),
      byStatus,
      lastSyncAt: settings?.lastSyncAt?.toISOString() ?? null,
      profilesWithoutPermission: profiles
        .filter((profile) => !hasCommentScopes(profile.network, profile.socialAccount?.scopes))
        .map(toCommentProfileDto),
    };
  }

  // ── Coleta imediata ───────────────────────────────────────────────────────
  /** Coloca na fila, agora, a coleta das entregas coletáveis da área (as mais recentes primeiro). */
  async sync(auth: AuthContext): Promise<CommentSyncResponse> {
    const workspaceId = auth.workspace.id;
    await this.enforceRate(
      `comments-sync:${workspaceId}`,
      SYNC_RATE_LIMIT,
      'Muitos pedidos de atualização em pouco tempo. Aguarde um instante e tente de novo.',
    );
    const now = this.tuning.now();
    const rows = await this.prisma.publicationTarget.findMany({
      where: { ...collectableTargetsWhere(now, this.config.env.COMMENTS_COLLECT_DAYS), workspaceId },
      orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
      take: Math.max(1, this.tuning.syncMaxTargets),
      select: { id: true, workspaceId: true, nextCommentsAt: true },
    });
    let queued = 0;
    for (const row of rows) {
      try {
        if (await this.dispatcher.dispatchTarget(row, now)) queued += 1;
      } catch (error) {
        // Fila fora do ar: o que não entrou agora entra pelo agendador, no horário normal.
        this.logger.warn(`Coleta imediata de comentários interrompida: ${describeError(error)}`);
        break;
      }
    }
    return { queued };
  }

  // ── Ações sobre um comentário ─────────────────────────────────────────────
  /** Gera ou refaz a sugestão da IA. NEW e FAILED passam a SUGGESTED; as demais situações só ganham o texto. */
  async suggest(auth: AuthContext, id: string): Promise<Comment> {
    const comment = await this.load(auth, id);
    if (NOT_SUGGESTABLE.includes(comment.status)) {
      throw this.invalidState('Este comentário já foi respondido ou a resposta está sendo enviada.');
    }
    if (!this.suggestions.available) {
      throw new AppException(
        'PROVIDER_NOT_CONFIGURED',
        409,
        'A IA não está configurada neste servidor. Escreva a resposta à mão ou peça ao administrador para cadastrar a chave.',
      );
    }
    await this.enforceRate(
      `comments-suggest:${auth.user.id}`,
      SUGGEST_RATE_LIMIT,
      'Muitas sugestões em pouco tempo. Aguarde um instante e tente de novo.',
    );
    const settings = await this.prisma.commentSettings.findUnique({
      where: { workspaceId: auth.workspace.id },
      select: { tone: true },
    });

    let suggestion: { text: string; model: string };
    try {
      suggestion = await this.suggestions.suggest({
        network: comment.network,
        profileName: comment.profile.name,
        publicationText: comment.target.textBody ?? comment.target.publication.baseText,
        tone: settings?.tone ?? '',
        authorName: comment.authorName,
        commentText: comment.text,
      });
    } catch (error) {
      if (!(error instanceof AiFailure)) throw error;
      throw new AppException(
        'AI_UNAVAILABLE',
        503,
        error.transient
          ? 'A IA está indisponível no momento. Tente de novo em instantes ou escreva a resposta à mão.'
          : 'A IA não conseguiu sugerir uma resposta para este comentário. Escreva a resposta à mão.',
      );
    }

    const data = {
      suggestion: suggestion.text,
      suggestionModel: suggestion.model,
      suggestedAt: new Date(),
    };
    // Condicional à situação: se o comentário foi respondido enquanto a IA escrevia, nada muda.
    const promoted = await this.prisma.comment.updateMany({
      where: { id, workspaceId: auth.workspace.id, status: { in: ['NEW', 'FAILED'] } },
      data: { ...data, status: 'SUGGESTED', errorMessage: null },
    });
    if (promoted.count === 0) {
      const kept = await this.prisma.comment.updateMany({
        where: { id, workspaceId: auth.workspace.id, status: { notIn: [...NOT_SUGGESTABLE] } },
        data,
      });
      if (kept.count === 0) {
        throw this.invalidState('Este comentário já foi respondido ou a resposta está sendo enviada.');
      }
    }
    return this.finish(auth, id);
  }

  /** APROVA a resposta: grava o texto aprovado e quem aprovou, passa a SENDING e manda para a fila de envio. */
  async reply(auth: AuthContext, id: string, input: ReplyCommentRequest, request: Request): Promise<Comment> {
    const comment = await this.load(auth, id);
    if (!REPLYABLE.includes(comment.status)) {
      throw this.invalidState('Este comentário não pode ser respondido na situação atual.');
    }
    if (
      comment.profile.removedAt !== null ||
      !hasCommentScopes(comment.network, comment.profile.socialAccount?.scopes)
    ) {
      throw new AppException(
        'COMMENTS_NOT_AUTHORIZED',
        409,
        'A conexão deste perfil não tem a permissão de comentários. Reconecte a conta em Conexões para responder.',
      );
    }

    const { count } = await this.prisma.comment.updateMany({
      where: { id, workspaceId: auth.workspace.id, status: { in: [...REPLYABLE] } },
      data: {
        status: 'SENDING',
        replyText: input.text,
        repliedById: auth.user.id,
        repliedAt: null,
        errorMessage: null,
        // Reaprovação depois de FAILED: uma tentativa anterior pode ter chegado à rede sem o Octopus saber. Com
        // `attempts` > 0 o worker confere as respostas já publicadas antes de enviar de novo.
        attempts: comment.status === 'FAILED' ? 1 : 0,
      },
    });
    if (count === 0) throw this.invalidState('Este comentário não pode ser respondido na situação atual.');

    // A auditoria registra quem aprovou e em quê; nunca o texto do comentário nem o da resposta.
    await this.audit.record({
      action: AUDIT_COMMENT_REPLY_APPROVED,
      auth,
      request,
      entity: 'comment',
      entityId: id,
      meta: {
        network: comment.network,
        targetId: comment.targetId,
        previousStatus: comment.status,
        replyLength: input.text.length,
        editedSuggestion: comment.suggestion !== null && comment.suggestion !== input.text,
      },
    });
    try {
      await this.amqp.publish(QUEUES.COMMENTS_REPLY, { commentId: id });
    } catch (error) {
      // Fica SENDING: o agendador recoloca na fila as respostas paradas.
      this.logger.warn(`Resposta ao comentário ${id} não entrou na fila agora: ${describeError(error)}`);
    }
    return this.finish(auth, id);
  }

  async ignore(auth: AuthContext, id: string, request: Request): Promise<Comment> {
    const comment = await this.transition(
      auth,
      id,
      IGNORABLE,
      () => ({ status: 'IGNORED', errorMessage: null }),
      'Este comentário não pode ser ignorado na situação atual.',
    );
    await this.audit.record({
      action: AUDIT_COMMENT_IGNORED,
      auth,
      request,
      entity: 'comment',
      entityId: id,
      meta: { network: comment.network, targetId: comment.targetId, previousStatus: comment.status },
    });
    return this.finish(auth, id);
  }

  /** Volta um IGNORED, BLOCKED ou FAILED para a caixa: SUGGESTED se já tem sugestão, senão NEW. */
  async restore(auth: AuthContext, id: string, request: Request): Promise<Comment> {
    const comment = await this.transition(
      auth,
      id,
      RESTORABLE,
      (row) => ({ status: row.suggestion === null ? 'NEW' : 'SUGGESTED', errorMessage: null }),
      'Só comentários ignorados, bloqueados ou com erro podem voltar para a caixa.',
    );
    await this.audit.record({
      action: AUDIT_COMMENT_RESTORED,
      auth,
      request,
      entity: 'comment',
      entityId: id,
      meta: { network: comment.network, targetId: comment.targetId, previousStatus: comment.status },
    });
    return this.finish(auth, id);
  }

  // ── Preferências ──────────────────────────────────────────────────────────
  async getSettings(auth: AuthContext): Promise<CommentSettings> {
    const row = await this.prisma.commentSettings.findUnique({ where: { workspaceId: auth.workspace.id } });
    return toCommentSettingsDto(row);
  }

  async updateSettings(
    auth: AuthContext,
    input: UpdateCommentSettingsRequest,
    request: Request,
  ): Promise<CommentSettings> {
    const workspaceId = auth.workspace.id;
    const data = {
      enabled: input.enabled,
      autoSuggest: input.autoSuggest,
      tone: input.tone,
      blocklist: cleanBlocklist(input.blocklist),
    };
    const row = await this.prisma.commentSettings.upsert({
      where: { workspaceId },
      create: { workspaceId, ...data },
      update: data,
    });
    // Sem o conteúdo da orientação nem os termos: só o que mudou de tamanho e de chave.
    await this.audit.record({
      action: AUDIT_COMMENT_SETTINGS_UPDATED,
      auth,
      request,
      entity: 'comment_settings',
      entityId: workspaceId,
      meta: {
        enabled: row.enabled,
        autoSuggest: row.autoSuggest,
        toneLength: row.tone.length,
        blocklistSize: row.blocklist.length,
      },
    });
    return toCommentSettingsDto(row);
  }

  // ── Apoio ─────────────────────────────────────────────────────────────────
  private async load(auth: AuthContext, id: string): Promise<ActionRow> {
    const row = await this.prisma.comment.findFirst({
      where: { id, workspaceId: auth.workspace.id },
      select: actionSelect,
    });
    if (!row) throw new AppException('NOT_FOUND', 404, 'Comentário não encontrado.');
    return row;
  }

  /** Mudança de situação condicional à situação lida (duas pessoas clicando ao mesmo tempo: só uma vence). */
  private async transition(
    auth: AuthContext,
    id: string,
    from: readonly CommentStatus[],
    data: (row: ActionRow) => { status: CommentStatus; errorMessage: null },
    message: string,
  ): Promise<ActionRow> {
    const comment = await this.load(auth, id);
    if (!from.includes(comment.status)) throw this.invalidState(message);
    const { count } = await this.prisma.comment.updateMany({
      where: { id, workspaceId: auth.workspace.id, status: comment.status },
      data: data(comment),
    });
    if (count === 0) throw this.invalidState(message);
    return comment;
  }

  /** Relê o comentário já alterado, avisa a tela e devolve a resposta. */
  private async finish(auth: AuthContext, id: string): Promise<Comment> {
    const row = await this.prisma.comment.findFirst({
      where: { id, workspaceId: auth.workspace.id },
      select: commentViewSelect,
    });
    if (!row) throw new AppException('NOT_FOUND', 404, 'Comentário não encontrado.');
    await this.notifier.updated(auth.workspace.id, row.id, row.status);
    return toCommentDto(row);
  }

  private invalidState(message: string): AppException {
    return new AppException('COMMENT_INVALID_STATE', 409, message);
  }

  private async enforceRate(key: string, limit: number, message: string): Promise<void> {
    const result = await this.rate.hit(key, limit, COMMENTS_RATE_WINDOW_SECONDS);
    if (result.allowed) return;
    const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000));
    throw new AppException('RATE_LIMITED', 429, message, { retryAfterSeconds });
  }
}
