import { Injectable } from '@nestjs/common';
import {
  type Destination,
  DESTINATION_LABELS,
  type DestinationTextInput,
  type PublicationDetail,
  resolveTargetOptions,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { AuditService } from '../audit/audit.service.js';
import { TextVariationService, type VariationRequest } from '../texts/text-variation.service.js';
import {
  assertFutureSchedule,
  assertTextWithinLimits,
  knownOptions,
  parseUpdateBody,
  titleFor,
  validationError,
} from './publication-input.js';
import { CANCELABLE_TARGET_STATUSES, RETRYABLE_TARGET_STATUSES } from './publication-state.js';
import { PublicationStateService, type TargetNotice } from './publication-state.service.js';
import { asOptionsRecord } from './publication-view.js';
import { PUBLICATION_NOT_FOUND_MESSAGE, PublicationsQueryService } from './publications-query.service.js';

/** O que `updateManyAndReturn` devolve de cada entrega que mudou de situação (para avisar a tela). */
const changedTargetSelect = {
  id: true,
  profileId: true,
  destination: true,
  status: true,
} as const satisfies Prisma.PublicationTargetSelect;

const retryCandidateSelect = {
  id: true,
  profile: {
    select: {
      id: true,
      name: true,
      network: true,
      status: true,
      statusReason: true,
      socialAccountId: true,
      socialAccount: { select: { status: true, statusReason: true } },
    },
  },
} as const satisfies Prisma.PublicationTargetSelect;
type RetryCandidate = Prisma.PublicationTargetGetPayload<{ select: typeof retryCandidateSelect }>;

interface TextChange {
  destination: Destination;
  data: Prisma.PublicationTextUpdateManyMutationInput;
  /** Texto final gravado (para refazer as versões por perfil). */
  text: { title: string | null; body: string };
}

/** Novo texto próprio de uma entrega (variação por perfil); nulos = vale o texto do destino. */
interface TargetTextChange {
  id: string;
  textTitle: string | null;
  textBody: string | null;
}

/**
 * Ações sobre uma publicação existente: alterar a agendada, cancelar e reenviar falhas. Toda mudança de situação
 * de entrega é um UPDATE CONDICIONAL pela situação atual (publication-state.ts): quem perde a corrida para o
 * worker não altera nada. Depois do commit, a situação geral é recalculada por `PublicationStateService`.
 */
/**
 * O envio à rede ainda não começou: o adaptador não gravou estado nenhum (`platformState` nulo, ou `{}` depois de
 * um recomeço do zero). Só estas entregas podem ser canceladas.
 */
const NOT_STARTED = {
  OR: [{ platformState: { equals: Prisma.DbNull } }, { platformState: { equals: {} } }],
} satisfies Prisma.PublicationTargetWhereInput;

@Injectable()
export class PublicationActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: PublicationStateService,
    private readonly bus: RealtimeBus,
    private readonly reader: PublicationsQueryService,
    private readonly variation: TextVariationService,
  ) {}

  /**
   * Só a AGENDADA em que nenhuma entrega saiu de SCHEDULED: novo horário (futuro) e/ou o texto de destinos que
   * ela já tem, revalidados como na criação. Sem `options` no texto, as opções do destino ficam como estão.
   * Novo horário mantém o intervalo entre perfis (`dueAt` = horário + `staggerIndex` × `staggerMinutes`). Com a
   * variação por perfil ligada, trocar o texto de um destino refaz as versões dos perfis daquele destino (IA sem
   * chave ou fora do ar: nada é alterado).
   */
  async update(id: string, body: unknown, auth: AuthContext, request: Request): Promise<PublicationDetail> {
    const input = parseUpdateBody(body);
    const workspaceId = auth.workspace.id;
    const now = new Date();
    const current = await this.prisma.publication.findFirst({
      where: { id, workspaceId },
      select: {
        mode: true,
        scheduledAt: true,
        baseText: true,
        varyTextPerProfile: true,
        staggerMinutes: true,
        texts: { select: { destination: true, options: true } },
        targets: {
          // Ordem dos alvos na criação, dentro de cada rede.
          orderBy: [{ staggerIndex: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            profileId: true,
            destination: true,
            status: true,
            queuedAt: true,
            options: true,
            profile: { select: { name: true } },
          },
        },
      },
    });
    if (!current) throw notFound();
    const active = current.targets.filter((target) => target.status !== 'SKIPPED');
    const untouched = active.every((target) => target.status === 'SCHEDULED' && target.queuedAt === null);
    if (current.mode !== 'SCHEDULED' || active.length === 0 || !untouched) throw notEditable();

    const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledAt) assertFutureSchedule(scheduledAt, now);

    const changes: TextChange[] = [];
    const seen = new Set<Destination>();
    (input.texts ?? []).forEach((text: DestinationTextInput, index) => {
      const path = `texts.${index}`;
      const label = DESTINATION_LABELS[text.destination];
      if (seen.has(text.destination)) {
        throw validationError([{ path, message: 'Há mais de um texto para o mesmo destino' }]);
      }
      seen.add(text.destination);
      const stored = current.texts.find((entry) => entry.destination === text.destination);
      if (!stored) {
        throw validationError([
          { path: `${path}.destination`, message: `Esta publicação não tem entregas em ${label}` },
        ]);
      }
      assertTextWithinLimits(text.destination, text, path);

      // As opções efetivas de CADA entrega do destino precisam continuar fechando com o novo texto.
      const options =
        text.options === undefined
          ? asOptionsRecord(stored.options)
          : knownOptions(text.destination, text.options);
      for (const target of current.targets) {
        if (target.destination !== text.destination) continue;
        const resolved = resolveTargetOptions(text.destination, options, asOptionsRecord(target.options));
        if (!resolved.success) {
          throw validationError(
            resolved.issues.map((issue) => ({
              path: [path, 'options', ...issue.path].map(String).join('.'),
              message: `${issue.message} (${target.profile.name})`,
            })),
          );
        }
      }
      const title = titleFor(text.destination, text.title);
      changes.push({
        destination: text.destination,
        text: { title, body: text.body },
        data: {
          title,
          body: text.body,
          options: options as Prisma.InputJsonObject,
          aiGenerated: text.aiGenerated,
          edited: text.edited,
        },
      });
    });

    // Variação por perfil: as versões dos destinos alterados são refeitas ANTES da transação (a IA pode demorar
    // ou falhar, e aí nada muda). O 1º perfil do destino fica com o texto do destino, como na criação.
    const targetTexts: TargetTextChange[] = [];
    if (current.varyTextPerProfile && changes.length > 0) {
      const requests: VariationRequest[] = [];
      const receivers: string[][] = [];
      for (const change of changes) {
        const [first, ...others] = current.targets.filter(
          (target) => target.destination === change.destination,
        );
        if (first) targetTexts.push({ id: first.id, textTitle: null, textBody: null });
        if (others.length === 0) continue;
        requests.push({
          destination: change.destination,
          text: change.text,
          baseText: current.baseText,
          count: others.length,
        });
        receivers.push(others.map((target) => target.id));
      }
      const versions = await this.variation.vary(requests);
      receivers.forEach((ids, index) => {
        ids.forEach((targetId, position) => {
          const version = versions[index]?.[position] ?? null;
          targetTexts.push({
            id: targetId,
            textTitle: version?.title ?? null,
            textBody: version?.body ?? null,
          });
        });
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // Condicional: a alteração só vale se TODAS as entregas ativas ainda estão SCHEDULED e nunca foram para a
      // fila. O UPDATE trava as linhas; se o agendador já pegou alguma, as contas não fecham e nada muda.
      const stillScheduled = await tx.publicationTarget.updateMany({
        where: { publicationId: id, workspaceId, status: 'SCHEDULED', queuedAt: null },
        data: { updatedAt: now },
      });
      const activeNow = await tx.publicationTarget.count({
        where: { publicationId: id, workspaceId, status: { not: 'SKIPPED' } },
      });
      if (stillScheduled.count === 0 || stillScheduled.count !== activeNow) throw notEditable();

      if (scheduledAt) {
        // Novo horário com o escalonamento mantido: cada entrega (as SKIPPED inclusive, para a tela) sai
        // `staggerIndex` × `staggerMinutes` depois do horário da publicação. As linhas já estão travadas acima.
        await tx.$executeRaw`
          UPDATE publication_targets
          SET "dueAt" = ${scheduledAt}::timestamptz
                + make_interval(mins => "staggerIndex" * ${current.staggerMinutes}::int)
          WHERE "publicationId" = ${id}::uuid
            AND "workspaceId" = ${workspaceId}::uuid
            AND status IN ('SCHEDULED', 'SKIPPED')`;
        await tx.publication.updateMany({ where: { id, workspaceId }, data: { scheduledAt } });
      }
      for (const target of targetTexts) {
        await tx.publicationTarget.updateMany({
          where: { id: target.id, publicationId: id, workspaceId },
          data: { textTitle: target.textTitle, textBody: target.textBody },
        });
      }
      for (const change of changes) {
        await tx.publicationText.updateMany({
          where: { publicationId: id, destination: change.destination, publication: { is: { workspaceId } } },
          data: change.data,
        });
      }
      await this.audit.record(
        {
          action: 'publication.updated',
          auth,
          entity: 'publication',
          entityId: id,
          meta: {
            ...(scheduledAt ? { scheduledAt: { from: current.scheduledAt, to: scheduledAt } } : {}),
            ...(changes.length > 0 ? { textsChanged: changes.map((change) => change.destination) } : {}),
            ...(targetTexts.length > 0
              ? { variedTargets: targetTexts.filter((target) => target.textBody !== null).length }
              : {}),
            targets: stillScheduled.count,
          },
          request,
        },
        tx,
      );
    });

    // Horário e textos não mexem na situação geral: se o recálculo não avisou a tela, avisa aqui.
    const result = await this.state.recompute(id);
    if (!result?.changed) {
      await this.bus.publish({
        type: 'publication.updated',
        workspaceId,
        at: new Date().toISOString(),
        publicationId: id,
      });
    }
    return this.reader.get(id, workspaceId);
  }

  /**
   * Cancela o que ainda não saiu: SCHEDULED, QUEUED ou WAITING_LIMIT cujo envio à rede NÃO começou (`NOT_STARTED`).
   * Entrega PUBLISHING já está saindo: fica. Entrega que voltou à espera no meio do envio (nova tentativa, a rede
   * ainda processando, limite atingido depois do upload) também fica: o vídeo pode já estar na rede, e marcá-la
   * como cancelada esconderia um post que existe — e que sairia em dobro ao publicar de novo.
   */
  async cancel(id: string, auth: AuthContext, request: Request): Promise<PublicationDetail> {
    const workspaceId = auth.workspace.id;
    await this.assertExists(id, workspaceId);
    const now = new Date();
    const waiting = { publicationId: id, workspaceId, status: { in: [...CANCELABLE_TARGET_STATUSES] } };

    const canceled = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.publicationTarget.updateManyAndReturn({
        where: { ...waiting, ...NOT_STARTED },
        data: { status: 'CANCELED', finishedAt: now },
        select: changedTargetSelect,
      });
      if (changed.length === 0) {
        const alreadySending = await tx.publicationTarget.count({ where: waiting });
        throw new AppException(
          'PUBLICATION_INVALID_STATE',
          409,
          alreadySending > 0
            ? 'As entregas que faltam já começaram a ser enviadas às redes e não podem mais ser canceladas.'
            : 'Nenhuma entrega desta publicação pode mais ser cancelada.',
        );
      }
      await this.audit.record(
        {
          action: 'publication.canceled',
          auth,
          entity: 'publication',
          entityId: id,
          meta: { canceled: changed.length },
          request,
        },
        tx,
      );
      return changed;
    });

    await this.afterTargetsChanged(id, workspaceId, canceled);
    return this.reader.get(id, workspaceId);
  }

  /**
   * RF-15: recoloca na fila as entregas FAILED — todas (`targetId` ausente) ou uma. `platformState` é mantido: o
   * adaptador retoma ou recomeça. Entrega cujo perfil está desconectado ou com a conexão fora de ACTIVE só volta
   * depois de reconectar: no lote, as que podem são reenviadas; se nenhuma pôde, CONNECTION_EXPIRED.
   */
  async retry(
    id: string,
    targetId: string | null,
    auth: AuthContext,
    request: Request,
  ): Promise<PublicationDetail> {
    const workspaceId = auth.workspace.id;
    await this.assertExists(id, workspaceId);
    if (targetId !== null) {
      const exists = await this.prisma.publicationTarget.count({
        where: { id: targetId, publicationId: id, workspaceId },
      });
      if (exists === 0) throw new AppException('NOT_FOUND', 404, 'Entrega não encontrada.');
    }

    const failed = await this.prisma.publicationTarget.findMany({
      where: {
        publicationId: id,
        workspaceId,
        status: { in: [...RETRYABLE_TARGET_STATUSES] },
        ...(targetId !== null ? { id: targetId } : {}),
      },
      select: retryCandidateSelect,
    });
    if (failed.length === 0) throw nothingToRetry(targetId !== null);

    const blocked = failed.filter((target) => blockedReason(target) !== null);
    const ready = failed.filter((target) => blockedReason(target) === null);
    if (ready.length === 0) throw connectionExpired(blocked);

    const now = new Date();
    const retried = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.publicationTarget.updateManyAndReturn({
        where: {
          id: { in: ready.map((target) => target.id) },
          publicationId: id,
          workspaceId,
          status: { in: [...RETRYABLE_TARGET_STATUSES] },
        },
        data: {
          status: 'SCHEDULED',
          dueAt: now,
          attempts: 0,
          errorKind: null,
          errorCode: null,
          errorMessage: null,
          finishedAt: null,
        },
        select: changedTargetSelect,
      });
      if (changed.length === 0) throw nothingToRetry(targetId !== null);
      await this.audit.record(
        {
          action: 'publication.retried',
          auth,
          entity: 'publication',
          entityId: id,
          meta: {
            retried: changed.length,
            blocked: blocked.length,
            ...(targetId !== null ? { targetId } : {}),
          },
          request,
        },
        tx,
      );
      return changed;
    });

    await this.afterTargetsChanged(id, workspaceId, retried);
    return this.reader.get(id, workspaceId);
  }

  /** Depois do commit: recalcula a publicação e avisa a tela de cada entrega que mudou de situação. */
  private async afterTargetsChanged(
    publicationId: string,
    workspaceId: string,
    targets: readonly Omit<TargetNotice, 'workspaceId' | 'publicationId'>[],
  ): Promise<void> {
    await this.state.recompute(publicationId);
    for (const target of targets) {
      await this.state.notifyTarget({ ...target, workspaceId, publicationId });
    }
  }

  private async assertExists(id: string, workspaceId: string): Promise<void> {
    const found = await this.prisma.publication.count({ where: { id, workspaceId } });
    if (found === 0) throw notFound();
  }
}

function notFound(): AppException {
  return new AppException('NOT_FOUND', 404, PUBLICATION_NOT_FOUND_MESSAGE);
}

function notEditable(): AppException {
  return new AppException(
    'PUBLICATION_INVALID_STATE',
    409,
    'Só é possível alterar uma publicação agendada que ainda não começou a ser enviada.',
  );
}

function nothingToRetry(single: boolean): AppException {
  return new AppException(
    'NOTHING_TO_RETRY',
    409,
    single ? 'Esta entrega não está com erro.' : 'Esta publicação não tem entregas com erro.',
  );
}

/** Por que a entrega não pode voltar para a fila agora (null = pode). */
function blockedReason(target: RetryCandidate): string | null {
  const { profile } = target;
  if (profile.socialAccountId === null || profile.socialAccount === null) {
    return `O perfil ${profile.name} está desconectado. Conecte a conta de novo na aba Conexões.`;
  }
  if (profile.socialAccount.status !== 'ACTIVE') {
    return (
      profile.socialAccount.statusReason ??
      `A conexão do perfil ${profile.name} expirou. Reconecte na aba Conexões.`
    );
  }
  if (profile.status !== 'ACTIVE') {
    return profile.statusReason ?? `A conexão do perfil ${profile.name} expirou. Reconecte na aba Conexões.`;
  }
  return null;
}

function connectionExpired(blocked: readonly RetryCandidate[]): AppException {
  const profiles = new Map(
    blocked.map((target) => [
      target.profile.id,
      {
        id: target.profile.id,
        name: target.profile.name,
        network: target.profile.network,
        reason: blockedReason(target),
      },
    ]),
  );
  const [first] = profiles.values();
  const message =
    profiles.size === 1 && first
      ? `Reconecte o perfil ${first.name} na aba Conexões para reenviar.`
      : 'Reconecte os perfis com a conexão expirada na aba Conexões para reenviar.';
  return new AppException('CONNECTION_EXPIRED', 409, message, { meta: { profiles: [...profiles.values()] } });
}
