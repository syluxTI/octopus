import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  checkMediaCompatibility,
  type CreatePublicationsRequest,
  type CreatePublicationsResponse,
  type Destination,
  DESTINATION_LABELS,
  DESTINATION_NETWORK,
  type DestinationTextInput,
  type Network,
  PROFILE_KIND_DESTINATIONS,
  resolveTargetOptions,
  type TargetInput,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { TextVariationService, type VariationRequest } from '../texts/text-variation.service.js';
import {
  assertFutureSchedule,
  assertTextWithinLimits,
  destinationLabels,
  knownOptions,
  parseCreateBody,
  targetInvalid,
  type TargetProblem,
  titleFor,
  validationError,
} from './publication-input.js';
import { PublicationStateService } from './publication-state.service.js';
import { orderDestinations } from './publication-view.js';
import { PublicationsQueryService } from './publications-query.service.js';

const MINUTE_MS = 60_000;

/** Hora prevista de uma entrega: a base da publicação mais o escalonamento do perfil dentro da rede (decisão P2). */
export function staggeredDueAt(base: Date, staggerIndex: number, staggerMinutes: number): Date {
  return new Date(base.getTime() + staggerIndex * staggerMinutes * MINUTE_MS);
}

const mediaSelect = {
  id: true,
  originalName: true,
  status: true,
  rejectionReason: true,
  durationMs: true,
  sizeBytes: true,
  purgedAt: true,
} as const satisfies Prisma.MediaAssetSelect;
type MediaRow = Prisma.MediaAssetGetPayload<{ select: typeof mediaSelect }>;
type ReadyMedia = MediaRow & { durationMs: number };

const profileSelect = {
  id: true,
  name: true,
  kind: true,
  network: true,
  enabled: true,
  status: true,
  statusReason: true,
  socialAccountId: true,
  socialAccount: { select: { status: true, statusReason: true } },
} as const satisfies Prisma.ProfileSelect;
type ProfileRow = Prisma.ProfileGetPayload<{ select: typeof profileSelect }>;

interface PlannedText {
  destination: Destination;
  title: string | null;
  body: string;
  options: Record<string, unknown>;
  aiGenerated: boolean;
  edited: boolean;
}

interface PlannedTarget {
  profileId: string;
  destination: Destination;
  /** Só as opções próprias do alvo (as do destino ficam no texto). */
  options: Record<string, unknown>;
  /** Posição dentro da rede, na ordem em que os alvos vieram (0 = sai no horário da publicação). */
  staggerIndex: number;
  /** Texto próprio do perfil (variação por perfil); null = vale o texto do destino. */
  text: { title: string | null; body: string } | null;
}

interface PlannedPublication {
  mediaAssetId: string;
  baseText: string;
  texts: PlannedText[];
  targets: PlannedTarget[];
}

/**
 * RF-12/RF-13: um clique cria uma publicação por vídeo, com uma entrega por alvo, em UMA transação. As regras estão
 * no cabeçalho de packages/shared/src/contracts/publications.ts. Nada é enviado daqui: as entregas nascem
 * SCHEDULED e o agendador do worker as coloca na fila quando `dueAt` vence.
 *
 * Decisões de 22/12/2026: YouTube e Shorts no mesmo canal são DOIS envios (P1, no lugar da D4); `staggerMinutes`
 * escalona os perfis da mesma rede (`staggerIndex` × intervalo somado ao `dueAt`); `varyTextPerProfile` pede à IA
 * uma redação por perfil ANTES da transação (IA sem chave ou fora do ar: nada é criado).
 */
@Injectable()
export class PublicationCreateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: PublicationStateService,
    private readonly reader: PublicationsQueryService,
    private readonly variation: TextVariationService,
  ) {}

  async create(body: unknown, auth: AuthContext, request: Request): Promise<CreatePublicationsResponse> {
    const input = parseCreateBody(body);
    const workspaceId = auth.workspace.id;
    let now = new Date();
    const scheduledAt = input.mode === 'SCHEDULED' && input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledAt) assertFutureSchedule(scheduledAt, now);
    const destinations = orderDestinations(input.targets.map((target) => target.destination));

    const media = await this.loadMedia(input, workspaceId);
    // Confere os perfis (existência, área, conexão); o resultado não é mais usado no planejamento.
    await this.loadProfiles(input.targets, workspaceId);
    assertTexts(input, destinations);
    assertMediaCompatible(input, media, destinations);
    const plans = plan(input, destinations);
    if (input.varyTextPerProfile) {
      await this.applyVariations(plans);
      // A IA pode levar algum tempo: "agora" (e o escalonamento a partir dele) conta do momento em que se grava.
      now = new Date();
    }

    const batchId = randomUUID();
    const base = scheduledAt ?? now;
    const mediaIds = [...media.keys()];
    const ids = await this.prisma.$transaction(
      async (tx) => {
        // Trava os vídeos contra exclusão até o fim da transação (quem apaga vídeo espera e encontra as publicações).
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM media_assets
          WHERE id IN (${Prisma.join(mediaIds.map((id) => Prisma.sql`${id}::uuid`))})
            AND "workspaceId" = ${workspaceId}::uuid
          FOR KEY SHARE`;
        if (locked.length !== mediaIds.length) throw mediaNotFound();

        const created: string[] = [];
        for (const [index, item] of plans.entries()) {
          const publication = await tx.publication.create({
            data: {
              workspaceId,
              createdById: auth.user.id,
              mediaAssetId: item.mediaAssetId,
              batchId,
              baseText: item.baseText,
              mode: input.mode,
              scheduledAt,
              varyTextPerProfile: input.varyTextPerProfile,
              staggerMinutes: input.staggerMinutes,
              // Dentro da transação o relógio do banco não anda: 1 ms por vídeo mantém a ordem do lote nas listas.
              createdAt: new Date(now.getTime() + index),
            },
            select: { id: true },
          });
          await tx.publicationText.createMany({
            data: item.texts.map((text) => ({
              publicationId: publication.id,
              destination: text.destination,
              title: text.title,
              body: text.body,
              options: text.options as Prisma.InputJsonObject,
              aiGenerated: text.aiGenerated,
              edited: text.edited,
            })),
          });
          await tx.publicationTarget.createMany({
            data: item.targets.map((target) => ({
              workspaceId,
              publicationId: publication.id,
              profileId: target.profileId,
              destination: target.destination,
              network: DESTINATION_NETWORK[target.destination],
              status: 'SCHEDULED' as const,
              dueAt: staggeredDueAt(base, target.staggerIndex, input.staggerMinutes),
              staggerIndex: target.staggerIndex,
              textTitle: target.text?.title ?? null,
              textBody: target.text?.body ?? null,
              options: target.options as Prisma.InputJsonObject,
            })),
          });
          await this.audit.record(
            {
              action: 'publication.created',
              auth,
              entity: 'publication',
              entityId: publication.id,
              meta: {
                batchId,
                mode: input.mode,
                scheduledAt,
                mediaAssetId: item.mediaAssetId,
                destinations,
                targets: item.targets.length,
                staggerMinutes: input.staggerMinutes,
                varyTextPerProfile: input.varyTextPerProfile,
                // Só a quantidade: o texto de cada perfil nunca vai para a auditoria.
                variedTargets: item.targets.filter((target) => target.text !== null).length,
              },
              request,
            },
            tx,
          );
          created.push(publication.id);
        }
        return created;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    // Situação geral e contadores saem das entregas (e a tela é avisada): nunca calculados aqui.
    await this.state.recomputeMany(ids);
    return { batchId, publications: await this.reader.details(ids, workspaceId) };
  }

  /**
   * Variação por perfil: para cada vídeo e cada destino com 2 ou mais perfis, a IA escreve uma redação por perfil
   * além do primeiro (que fica com o texto do destino). Versão que a IA não entregou dentro das regras também fica
   * com o texto do destino.
   */
  private async applyVariations(plans: readonly PlannedPublication[]): Promise<void> {
    const requests: VariationRequest[] = [];
    const receivers: PlannedTarget[][] = [];
    for (const item of plans) {
      for (const text of item.texts) {
        const [, ...others] = item.targets.filter((target) => target.destination === text.destination);
        if (others.length === 0) continue;
        requests.push({
          destination: text.destination,
          text: { title: text.title, body: text.body },
          baseText: item.baseText,
          count: others.length,
        });
        receivers.push(others);
      }
    }
    const versions = await this.variation.vary(requests);
    receivers.forEach((targets, index) => {
      targets.forEach((target, position) => {
        target.text = versions[index]?.[position] ?? null;
      });
    });
  }

  /** Vídeo inexistente ou de outra área: 404. Fora de READY ou com o arquivo removido: MEDIA_NOT_READY. */
  private async loadMedia(
    input: CreatePublicationsRequest,
    workspaceId: string,
  ): Promise<Map<string, ReadyMedia>> {
    const ids = [...new Set(input.items.map((item) => item.mediaAssetId))];
    const rows = await this.prisma.mediaAsset.findMany({
      where: { id: { in: ids }, workspaceId },
      select: mediaSelect,
    });
    if (rows.length !== ids.length) throw mediaNotFound();

    const ready = new Map<string, ReadyMedia>();
    const pending: MediaRow[] = [];
    for (const row of rows) {
      if (row.status === 'READY' && row.durationMs !== null && row.purgedAt === null)
        ready.set(row.id, { ...row, durationMs: row.durationMs });
      else pending.push(row);
    }
    const [first] = pending;
    if (first) {
      throw new AppException('MEDIA_NOT_READY', 409, mediaNotReadyMessage(first), {
        meta: { media: pending.map((row) => ({ mediaAssetId: row.id, status: row.status })) },
      });
    }
    return ready;
  }

  /**
   * Todo alvo é um perfil DESTA área, conectado, ligado, com perfil e conexão ativos, e de um tipo que publica
   * naquele destino. Senão: TARGET_INVALID com `meta.targets` (qual e por quê).
   */
  private async loadProfiles(
    targets: readonly TargetInput[],
    workspaceId: string,
  ): Promise<Map<string, ProfileRow>> {
    const ids = [...new Set(targets.map((target) => target.profileId))];
    const rows = await this.prisma.profile.findMany({
      where: { id: { in: ids }, workspaceId },
      select: profileSelect,
    });
    const profiles = new Map(rows.map((row) => [row.id, row]));
    const problems = targets.flatMap((target) => {
      const problem = targetProblem(target, profiles.get(target.profileId));
      return problem ? [problem] : [];
    });
    if (problems.length > 0) throw targetInvalid(problems);
    return profiles;
  }
}

function mediaNotFound(): AppException {
  return new AppException('NOT_FOUND', 404, 'Vídeo não encontrado.');
}

function mediaNotReadyMessage(media: MediaRow): string {
  const name = `O vídeo ${media.originalName}`;
  if (media.purgedAt !== null) {
    return `O arquivo do vídeo ${media.originalName} foi removido para liberar espaço e não pode mais ser publicado. Envie o vídeo de novo.`;
  }
  if (media.status === 'UPLOADING') return `${name} ainda está sendo enviado.`;
  if (media.status === 'PROCESSING') return `${name} ainda está sendo processado. Aguarde alguns instantes.`;
  if (media.status === 'REJECTED') {
    return `${name} foi recusado${media.rejectionReason ? `: ${media.rejectionReason}` : ''} e não pode ser publicado.`;
  }
  return `${name} não está pronto para publicar.`;
}

function targetProblem(target: TargetInput, profile: ProfileRow | undefined): TargetProblem | null {
  const base = { profileId: target.profileId, destination: target.destination };
  if (!profile) return { ...base, reason: 'NOT_FOUND', message: 'Perfil não encontrado.' };
  const named = { ...base, profileName: profile.name };
  if (profile.socialAccountId === null || profile.socialAccount === null) {
    return {
      ...named,
      reason: 'DISCONNECTED',
      message: `O perfil ${profile.name} está desconectado. Conecte a conta de novo na aba Conexões.`,
    };
  }
  if (!profile.enabled) {
    return {
      ...named,
      reason: 'DISABLED',
      message: `O perfil ${profile.name} está desligado. Ligue-o na aba Conexões para publicar nele.`,
    };
  }
  if (profile.socialAccount.status !== 'ACTIVE' || profile.status !== 'ACTIVE') {
    const reason =
      (profile.socialAccount.status !== 'ACTIVE' ? profile.socialAccount.statusReason : null) ??
      profile.statusReason;
    return {
      ...named,
      reason: 'CONNECTION_INACTIVE',
      message: reason ?? `A conexão do perfil ${profile.name} precisa ser refeita na aba Conexões.`,
    };
  }
  if (!PROFILE_KIND_DESTINATIONS[profile.kind].includes(target.destination)) {
    return {
      ...named,
      reason: 'DESTINATION_NOT_SUPPORTED',
      message: `O perfil ${profile.name} não publica em ${DESTINATION_LABELS[target.destination]}.`,
    };
  }
  return null;
}

/** Existe texto, dentro dos limites da rede, para cada destino presente nos alvos — em todos os vídeos do lote. */
function assertTexts(input: CreatePublicationsRequest, destinations: readonly Destination[]): void {
  const missing = input.items.flatMap((item, index) => {
    const absent = destinations.filter(
      (destination) => !item.texts.some((text) => text.destination === destination),
    );
    return absent.length > 0 ? [{ index, mediaAssetId: item.mediaAssetId, destinations: absent }] : [];
  });
  if (missing.length > 0) {
    const all = orderDestinations(missing.flatMap((entry) => entry.destinations));
    throw new AppException('TEXT_MISSING', 422, `Falta o texto para ${destinationLabels(all)}.`, {
      meta: { destinations: all, items: missing },
    });
  }
  input.items.forEach((item, itemIndex) => {
    item.texts.forEach((text, textIndex) => {
      // Texto de destino que não está nos alvos é descartado: não há por que conferi-lo.
      if (!destinations.includes(text.destination)) return;
      assertTextWithinLimits(text.destination, text, `items.${itemIndex}.texts.${textIndex}`);
    });
  });
}

/** O vídeo é aceito por cada destino dos alvos (duração e tamanho; ver platforms.ts). */
function assertMediaCompatible(
  input: CreatePublicationsRequest,
  media: ReadonlyMap<string, ReadyMedia>,
  destinations: readonly Destination[],
): void {
  const refused: { mediaAssetId: string; destination: Destination; reasons: string[] }[] = [];
  for (const mediaAssetId of new Set(input.items.map((item) => item.mediaAssetId))) {
    const asset = media.get(mediaAssetId) as ReadyMedia;
    for (const destination of destinations) {
      const check = checkMediaCompatibility(destination, {
        durationMs: asset.durationMs,
        sizeBytes: Number(asset.sizeBytes),
      });
      if (!check.ok) refused.push({ mediaAssetId, destination, reasons: check.reasons });
    }
  }
  const [first] = refused;
  if (!first) return;
  const name = (media.get(first.mediaAssetId) as ReadyMedia).originalName;
  throw new AppException('MEDIA_INVALID', 422, `${first.reasons.join('. ')} (vídeo ${name}).`, {
    meta: { media: refused },
  });
}

/**
 * Monta o que será gravado: textos só dos destinos presentes nos alvos e uma entrega por alvo, com as opções
 * próprias e a posição dentro da rede (`staggerIndex`: 0 para a primeira entrega de cada rede, na ordem do corpo;
 * YouTube e Shorts do mesmo canal são duas entregas da rede YOUTUBE, em sequência).
 */
function plan(input: CreatePublicationsRequest, destinations: readonly Destination[]): PlannedPublication[] {
  return input.items.map((item): PlannedPublication => {
    const positions = new Map<Network, number>();
    const texts = new Map<Destination, DestinationTextInput>(
      item.texts
        .filter((text) => destinations.includes(text.destination))
        .map((text) => [text.destination, text]),
    );
    const targets = input.targets.map((target, targetIndex): PlannedTarget => {
      const text = texts.get(target.destination) as DestinationTextInput;
      const ownOptions = knownOptions(target.destination, target.options);
      const resolved = resolveTargetOptions(
        target.destination,
        knownOptions(target.destination, text.options),
        ownOptions,
      );
      if (!resolved.success) {
        // O schema da entrada já confere isto; aqui é só a garantia de que nada sem opções efetivas é gravado.
        throw validationError(
          resolved.issues.map((issue) => ({
            path: ['targets', targetIndex, 'options', ...issue.path].map(String).join('.'),
            message: issue.message,
          })),
        );
      }
      const network = DESTINATION_NETWORK[target.destination];
      const staggerIndex = positions.get(network) ?? 0;
      positions.set(network, staggerIndex + 1);
      return {
        profileId: target.profileId,
        destination: target.destination,
        options: ownOptions,
        staggerIndex,
        text: null,
      };
    });
    return {
      mediaAssetId: item.mediaAssetId,
      baseText: item.baseText,
      texts: orderDestinations(texts.keys()).map((destination): PlannedText => {
        const text = texts.get(destination) as DestinationTextInput;
        return {
          destination,
          title: titleFor(destination, text.title),
          body: text.body,
          options: knownOptions(destination, text.options),
          aiGenerated: text.aiGenerated,
          edited: text.edited,
        };
      }),
      targets,
    };
  });
}
