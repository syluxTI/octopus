import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/app-exception.js';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { classifyTikTokFailReason } from '../../providers/errors/tiktok.errors.js';
import { asRecord, parseJsonSafe, readString } from '../../providers/http/json.js';
import { PublishAdapters } from '../../providers/provider.types.js';
import { asDraftTracker } from '../../providers/publish/draft-tracking.js';
import { AuditService } from '../audit/audit.service.js';
import { ProfileCredentialsService } from '../connections/profile-credentials.service.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import { DraftPromotionService } from '../metrics/draft-promotion.service.js';
import { describeError } from '../publishing/publishing.utils.js';
import { TIKTOK_SIGNATURE_MAX_AGE_SECONDS, verifyTikTokSignature } from './tiktok-signature.js';

/**
 * O que foi feito com um aviso do TikTok:
 *   promoted     rascunho identificado: a entrega passou a PUBLISHED
 *   scheduled    o acompanhamento da entrega foi adiantado (a coleta confere a rede em seguida)
 *   failed       o TikTok informou falha do rascunho: motivo gravado na entrega
 *   expired      a conta removeu o acesso do Octopus: conexão marcada como expirada
 *   noted        o post deixou de ser público: registrado, e a coleta confere em seguida
 *   ignored      evento que o Octopus não usa, de outro aplicativo ou sem entrega correspondente
 *   duplicate    aviso repetido (o TikTok entrega "pelo menos uma vez")
 *   retry        a entrega ainda está sendo gravada pelo worker: resposta 503 para o TikTok reenviar
 */
export type TikTokWebhookResult =
  'promoted' | 'scheduled' | 'failed' | 'expired' | 'noted' | 'ignored' | 'duplicate' | 'retry';

export const AUDIT_TARGET_POST_UNAVAILABLE = 'publication.target_post_unavailable';
export const AUDIT_TIKTOK_AUTHORIZATION_REMOVED = 'connection.tiktok_authorization_removed';

const NETWORK = 'TIKTOK' as const;

/** Motivos de `authorization.removed` (página de eventos). */
const REMOVAL_REASONS: Record<number, string> = {
  1: 'a pessoa desconectou o aplicativo no TikTok',
  2: 'a conta do TikTok foi excluída',
  3: 'a idade informada na conta do TikTok mudou',
  4: 'a conta do TikTok foi banida',
  5: 'o acesso foi revogado pelo aplicativo',
};

const targetSelect = {
  id: true,
  workspaceId: true,
  publicationId: true,
  profileId: true,
  destination: true,
  network: true,
  status: true,
  externalId: true,
  profile: { select: { username: true } },
} as const satisfies Prisma.PublicationTargetSelect;
type TargetRow = Prisma.PublicationTargetGetPayload<{ select: typeof targetSelect }>;

interface TikTokEvent {
  event: string;
  clientKey: string | null;
  openId: string | null;
  publishId: string | null;
  postId: string | null;
  reason: string | null;
}

/**
 * WEBHOOK DO TIKTOK (docs/integracoes.md §8.11) — caminho (b) da identificação do post de um rascunho.
 *
 *  1. `TIKTOK_WEBHOOK_ENABLED=false` → a rota responde 404.
 *  2. ASSINATURA: `TikTok-Signature` conferida sobre o corpo bruto com o segredo do aplicativo do TikTok EM USO
 *     (`IntegrationSettings`: painel ou ambiente). Sem segredo, sem cabeçalho ou assinatura errada → 401, e nada
 *     é lido do corpo.
 *  3. IDEMPOTÊNCIA: toda mudança é condicional à situação da entrega (um aviso repetido não encontra o que mudar);
 *     além disso, o resumo do corpo fica marcado no Redis depois de tratado, e a repetição nem chega ao banco.
 *  4. EVENTOS
 *       post.publish.publicly_available            a entrega DRAFT_SENT daquele `publish_id` passa a PUBLISHED com
 *                                                  o `post_id`, o link e as métricas ligadas;
 *       post.publish.complete                      a pessoa concluiu o post (o aviso não traz o id): adianta o
 *                                                  acompanhamento, que confere a situação e a lista de vídeos;
 *       post.publish.failed                        motivo gravado na entrega em rascunho (continua DRAFT_SENT);
 *       post.publish.no_longer_publicaly_available registrado na auditoria; a coleta de métricas é adiantada e
 *                                                  decide (post apagado → para de medir);
 *       authorization.removed                      a conexão daquela conta é marcada como expirada
 *                                                  (`ProfileCredentialsService.reportAuthFailure`, sem renovar);
 *       demais (inbox_delivered, Video Kit...)     ignorados com 200.
 * Aviso de outro aplicativo (`client_key` diferente) é ignorado. O `post_id` é lido do TEXTO do aviso (inteiro de
 * 64 bits). Nada do corpo vai para log além do nome do evento e dos ids da entrega.
 */
@Injectable()
export class TikTokWebhookService {
  private readonly logger = new Logger(TikTokWebhookService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly settings: IntegrationSettings,
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly adapters: PublishAdapters,
    private readonly credentials: ProfileCredentialsService,
    private readonly drafts: DraftPromotionService,
    private readonly audit: AuditService,
  ) {}

  /** Passos 1 e 2: lança 404 (desligado) ou 401 (assinatura). Rápido e sem banco. */
  assertAuthentic(rawBody: Buffer, signatureHeader: string | undefined, now: Date = new Date()): void {
    if (!this.config.env.TIKTOK_WEBHOOK_ENABLED) {
      throw new AppException('NOT_FOUND', 404, 'Recurso não encontrado.');
    }
    const secret = this.settings.network(NETWORK).clientSecret;
    const verdict = secret
      ? verifyTikTokSignature({ header: signatureHeader, rawBody, secret, now })
      : 'missing';
    if (verdict !== 'ok') {
      this.logger.warn(
        secret
          ? `Aviso do TikTok recusado: assinatura ${verdict}.`
          : 'Aviso do TikTok recusado: o aplicativo do TikTok não está configurado neste servidor.',
      );
      throw new AppException('UNAUTHENTICATED', 401, 'Assinatura inválida.');
    }
  }

  /** Passos 3 e 4, para um corpo já autenticado. */
  async process(rawBody: Buffer, now: Date = new Date()): Promise<TikTokWebhookResult> {
    const event = parseEvent(rawBody.toString('utf8'));
    if (!event) return 'ignored';

    const clientKey = this.settings.network(NETWORK).clientId;
    if (event.clientKey && clientKey && event.clientKey !== clientKey) {
      this.logger.warn(`Aviso do TikTok de outro aplicativo ignorado (${event.event}).`);
      return 'ignored';
    }

    const seenKey = `webhooks:tiktok:${createHash('sha256').update(rawBody).digest('hex')}`;
    if ((await this.cache.getJson<number>(seenKey)) !== null) return 'duplicate';

    const result = await this.dispatch(event, now);
    this.logger.log(`Aviso do TikTok ${event.event}: ${result}.`);
    // Só o que foi tratado até o fim fica marcado: o que pediu reenvio precisa passar de novo.
    if (result !== 'retry') await this.cache.setJson(seenKey, 1, TIKTOK_SIGNATURE_MAX_AGE_SECONDS);
    return result;
  }

  private dispatch(event: TikTokEvent, now: Date): Promise<TikTokWebhookResult> {
    switch (event.event) {
      case 'post.publish.publicly_available':
        return this.onPubliclyAvailable(event, now);
      case 'post.publish.complete':
        return this.onComplete(event, now);
      case 'post.publish.failed':
        return this.onFailed(event, now);
      case 'post.publish.no_longer_publicaly_available':
        return this.onNoLongerPublic(event, now);
      case 'authorization.removed':
        return this.onAuthorizationRemoved(event);
      default:
        return Promise.resolve('ignored');
    }
  }

  // ── Eventos do post ───────────────────────────────────────────────────────

  private async onPubliclyAvailable(event: TikTokEvent, now: Date): Promise<TikTokWebhookResult> {
    const { publishId, postId } = event;
    if (!publishId || !postId) return 'ignored';
    const draft = await this.findDraft(event, publishId);
    if (!draft) return (await this.isBeingSaved(publishId)) ? 'retry' : 'ignored';
    const permalink = await this.linkOf(draft, postId);
    const promoted = await this.drafts.promote(draft, { externalId: postId, permalink }, now, 'webhook');
    // Não promoveu: outro caminho (ou o mesmo aviso, repetido) chegou antes.
    return promoted ? 'promoted' : 'duplicate';
  }

  private async onComplete(event: TikTokEvent, now: Date): Promise<TikTokWebhookResult> {
    if (!event.publishId) return 'ignored';
    const draft = await this.findDraft(event, event.publishId);
    if (!draft) return (await this.isBeingSaved(event.publishId)) ? 'retry' : 'ignored';
    const { count } = await this.prisma.publicationTarget.updateMany({
      where: { id: draft.id, workspaceId: draft.workspaceId, status: 'DRAFT_SENT' },
      data: { nextMetricsAt: now },
    });
    return count > 0 ? 'scheduled' : 'duplicate';
  }

  private async onFailed(event: TikTokEvent, now: Date): Promise<TikTokWebhookResult> {
    if (!event.publishId) return 'ignored';
    // Entrega ainda em envio: o worker lê o mesmo FAILED na consulta de situação e trata como erro de envio.
    const draft = await this.findDraft(event, event.publishId);
    if (!draft) return 'ignored';
    const code = event.reason ?? 'failed';
    const marked = await this.drafts.markFailed(
      draft,
      { code, message: classifyTikTokFailReason(code).message },
      now,
    );
    return marked ? 'failed' : 'duplicate';
  }

  private async onNoLongerPublic(event: TikTokEvent, now: Date): Promise<TikTokWebhookResult> {
    if (!event.postId) return 'ignored';
    const targets = await this.prisma.publicationTarget.findMany({
      where: { network: NETWORK, status: 'PUBLISHED', externalId: event.postId, ...profileFilter(event) },
      select: targetSelect,
    });
    for (const target of targets) {
      // Só adianta a coleta de quem ainda é medido; é ela que confere a rede e decide parar.
      await this.prisma.publicationTarget.updateMany({
        where: {
          id: target.id,
          workspaceId: target.workspaceId,
          status: 'PUBLISHED',
          nextMetricsAt: { not: null },
        },
        data: { nextMetricsAt: now },
      });
      await this.audit.record({
        action: AUDIT_TARGET_POST_UNAVAILABLE,
        userId: null,
        workspaceId: target.workspaceId,
        entity: 'publication_target',
        entityId: target.id,
        meta: {
          publicationId: target.publicationId,
          profileId: target.profileId,
          destination: target.destination,
          network: target.network,
          externalId: target.externalId,
        },
      });
    }
    return targets.length > 0 ? 'noted' : 'ignored';
  }

  // ── Conta ─────────────────────────────────────────────────────────────────

  private async onAuthorizationRemoved(event: TikTokEvent): Promise<TikTokWebhookResult> {
    if (!event.openId) return 'ignored';
    // A mesma conta pode estar conectada em mais de uma área de trabalho.
    const profiles = await this.prisma.profile.findMany({
      where: {
        network: NETWORK,
        externalId: event.openId,
        removedAt: null,
        socialAccountId: { not: null },
      },
      select: { id: true, workspaceId: true },
    });
    const why = REMOVAL_REASONS[Number(event.reason)] ?? 'o acesso foi removido no TikTok';
    const reason = `O TikTok avisou que o acesso do Octopus a esta conta foi removido (${why}). Conecte a conta novamente.`;
    let expired = 0;
    for (const profile of profiles) {
      const outcome = await this.credentials.reportAuthFailure(profile.id, reason, { renew: false });
      if (outcome === 'IGNORED') continue;
      expired += 1;
      await this.audit.record({
        action: AUDIT_TIKTOK_AUTHORIZATION_REMOVED,
        userId: null,
        workspaceId: profile.workspaceId,
        entity: 'profile',
        entityId: profile.id,
        meta: { network: NETWORK, removalReason: event.reason ?? null },
      });
    }
    return expired > 0 ? 'expired' : 'ignored';
  }

  // ── Apoio ─────────────────────────────────────────────────────────────────

  /** A entrega em rascunho daquele envio (`publish_id`), da conta do aviso quando ele a informa. */
  private findDraft(event: TikTokEvent, publishId: string): Promise<TargetRow | null> {
    return this.prisma.publicationTarget.findFirst({
      where: { network: NETWORK, status: 'DRAFT_SENT', externalId: publishId, ...profileFilter(event) },
      select: targetSelect,
    });
  }

  /**
   * O aviso chegou antes de o worker gravar DRAFT_SENT? (o `publish_id` ainda está só no estado do adaptador)
   * Nesse caso a resposta é 503 e o TikTok reenvia depois.
   */
  private async isBeingSaved(publishId: string): Promise<boolean> {
    const count = await this.prisma.publicationTarget.count({
      where: {
        network: NETWORK,
        status: { in: ['QUEUED', 'PUBLISHING'] },
        platformState: { path: ['publishId'], equals: publishId },
      },
    });
    return count > 0;
  }

  /**
   * Link do post: `share_url` pela API (melhor esforço) e, na falta, o endereço público do vídeo montado com o
   * nome de usuário (formato dos exemplos oficiais de incorporação). Sem os dois, a entrega sai sem link e a
   * tela não mostra "Ver post".
   */
  private async linkOf(target: TargetRow, postId: string): Promise<string | null> {
    try {
      const tracker = asDraftTracker(this.adapters.get(target.destination));
      if (tracker) {
        const credentials = await this.credentials.getForProfile(target.profileId);
        const link = await tracker.fetchPostLink({ credentials, postId });
        if (link) return link;
      }
    } catch (error) {
      this.logger.debug(`Entrega ${target.id}: link do post não obtido pela API (${describeError(error)}).`);
    }
    const username = target.profile.username?.replace(/^@/, '');
    return username && /^\d+$/.test(postId)
      ? `https://www.tiktok.com/@${encodeURIComponent(username)}/video/${postId}`
      : null;
  }
}

function profileFilter(event: TikTokEvent): { profile?: { externalId: string } } {
  return event.openId ? { profile: { externalId: event.openId } } : {};
}

/** Lê o aviso; null quando não é um aviso reconhecível. `content` é um TEXTO JSON dentro do JSON. */
function parseEvent(text: string): TikTokEvent | null {
  const body = asRecord(parseJsonSafe(text));
  const event = readString(body, 'event');
  if (!body || !event) return null;
  const rawContent = body['content'];
  const contentText = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent ?? {});
  const content = asRecord(parseJsonSafe(contentText));
  // Inteiro de 64 bits: lido do texto para não perder dígitos (aceita também o id entre aspas).
  const postId =
    /"post_id"\s*:\s*"?(\d+)"?/.exec(contentText)?.[1] ??
    (typeof content?.['post_id'] === 'string' ? readString(content, 'post_id') : null);
  return {
    event,
    clientKey: readString(body, 'client_key'),
    openId: readString(body, 'user_openid'),
    publishId: readString(content, 'publish_id'),
    postId,
    reason: readString(content, 'reason'),
  };
}
