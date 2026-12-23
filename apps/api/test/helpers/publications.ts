/**
 * PUBLICAÇÕES NOS TESTES — vídeo pronto, publicação com entregas em situações escolhidas e um TikTok falso para a
 * consulta do que cada conta aceita. Tudo gravado direto no banco do app de teste; nada sai para a internet.
 *
 * 1) VÍDEO PRONTO (só o registro; não há arquivo no armazenamento):
 *
 *      const video = await createPublicationVideo(ctx, { workspaceId, uploadedById: user.id, durationMs: 45_000 });
 *
 * 2) PUBLICAÇÃO COM ENTREGAS NAS SITUAÇÕES QUE O TESTE PRECISA (é o que a Onda 4 usa para ter posts publicados):
 *
 *      const { publication, targets, media } = await createPublicationFixture(ctx, {
 *        workspaceId,
 *        createdById: user.id,
 *        targets: [
 *          { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'PUBLISHED', views: 120 },
 *          { profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO', status: 'FAILED', errorKind: 'AUTH' },
 *        ],
 *      });
 *
 *    Cada situação nasce com as colunas que o worker teria gravado (PUBLISHED com `publishedAt`, `externalId` e
 *    `permalink`; FAILED com `errorKind` e `errorMessage`; QUEUED com `queuedAt`...) e qualquer coluna pode ser
 *    informada por cima. A situação geral e os contadores da publicação saem das entregas, pela mesma regra do
 *    worker (`derivePublicationState`). Sem `texts`, nasce um texto por destino presente nas entregas. Sem
 *    `mediaAssetId`, um vídeo novo é criado.
 */
import { DESTINATION_NETWORK, type Destination } from '@octopus/shared';
import type {
  MediaAsset,
  Prisma,
  Publication,
  PublicationMode,
  PublicationTarget,
  PublicationText,
  TargetStatus,
} from '../../src/generated/prisma/client.js';
import { derivePublicationState } from '../../src/modules/publications/publication-state.js';
import type { TestApp } from './app.js';

let sequence = 0;
const next = (): number => (sequence += 1);

// ── Vídeo ───────────────────────────────────────────────────────────────────
export interface PublicationVideoOptions {
  workspaceId: string;
  uploadedById: string;
  originalName?: string;
  /** Padrão READY (o que a publicação exige). */
  status?: MediaAsset['status'];
  /** Padrão 30 s (vale como Short). */
  durationMs?: number | null;
  sizeBytes?: number;
  thumbnailKey?: string | null;
  createdAt?: Date;
}

/** Registro de um vídeo vertical 1080x1920 já validado (sem arquivo no armazenamento). */
export async function createPublicationVideo(
  ctx: TestApp,
  options: PublicationVideoOptions,
): Promise<MediaAsset> {
  const n = next();
  return ctx.prisma.mediaAsset.create({
    data: {
      workspaceId: options.workspaceId,
      uploadedById: options.uploadedById,
      originalName: options.originalName ?? `video-${n}.mp4`,
      storageKey: `testes/publicacoes/${crypto.randomUUID()}.mp4`,
      sizeBytes: BigInt(options.sizeBytes ?? 5_000_000),
      mimeType: 'video/mp4',
      status: options.status ?? 'READY',
      durationMs: options.durationMs === undefined ? 30_000 : options.durationMs,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      container: 'mp4',
      thumbnailKey: options.thumbnailKey ?? null,
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    },
  });
}

// ── Publicação com entregas ─────────────────────────────────────────────────
type TargetColumns = Pick<
  PublicationTarget,
  | 'dueAt'
  | 'attempts'
  | 'errorKind'
  | 'errorCode'
  | 'errorMessage'
  | 'skippedReason'
  | 'queuedAt'
  | 'startedAt'
  | 'publishedAt'
  | 'finishedAt'
  | 'externalId'
  | 'permalink'
  | 'views'
  | 'likes'
  | 'comments'
  | 'shares'
  | 'saves'
  | 'metricsAt'
  | 'nextMetricsAt'
>;

export interface FixtureTargetInput extends Partial<TargetColumns> {
  profileId: string;
  destination: Destination;
  /** Padrão SCHEDULED. */
  status?: TargetStatus;
  /** Opções só deste alvo (as do destino ficam em `texts[].options`). */
  options?: Record<string, unknown>;
  platformState?: Record<string, unknown>;
}

export interface FixtureTextInput {
  destination: Destination;
  title?: string | null;
  body?: string;
  options?: Record<string, unknown>;
  aiGenerated?: boolean;
  edited?: boolean;
}

export interface PublicationFixtureOptions {
  workspaceId: string;
  createdById: string;
  /** Padrão: cria um vídeo READY de 30 s. */
  mediaAssetId?: string;
  /** Padrão NOW; com `scheduledAt` informado, SCHEDULED. */
  mode?: PublicationMode;
  scheduledAt?: Date | null;
  batchId?: string | null;
  baseText?: string;
  createdAt?: Date;
  /** Padrão: um texto por destino presente nas entregas. */
  texts?: FixtureTextInput[];
  targets: FixtureTargetInput[];
}

export interface PublicationFixture {
  publication: Publication;
  media: MediaAsset;
  texts: PublicationText[];
  /** Na ordem em que foram pedidas. */
  targets: PublicationTarget[];
}

/** Colunas que o worker (ou a API) teria gravado em uma entrega que chegou a esta situação. */
function defaultsFor(status: TargetStatus, at: Date, n: number): Partial<TargetColumns> {
  switch (status) {
    case 'SCHEDULED':
      return {};
    case 'QUEUED':
      return { queuedAt: at };
    case 'PUBLISHING':
    case 'WAITING_LIMIT':
      return { queuedAt: at, startedAt: at };
    case 'PUBLISHED':
      return {
        queuedAt: at,
        startedAt: at,
        publishedAt: at,
        finishedAt: at,
        externalId: `post-${n}`,
        permalink: `https://rede.test/post/${n}`,
      };
    case 'DRAFT_SENT':
      return {
        queuedAt: at,
        startedAt: at,
        finishedAt: at,
        externalId: `v_inbox_file~v2.${n}`,
      };
    case 'FAILED':
      return {
        queuedAt: at,
        startedAt: at,
        finishedAt: at,
        attempts: 1,
        errorKind: 'CONTENT',
        errorCode: 'recusado',
        errorMessage: 'A rede recusou o vídeo.',
      };
    case 'CANCELED':
      return { finishedAt: at };
    case 'SKIPPED':
      return { finishedAt: at, skippedReason: 'Não enviado de propósito.' };
  }
}

/**
 * Grava uma publicação com as entregas nas situações pedidas, sem passar pela API nem pelo worker. A situação
 * geral, os contadores e as datas da publicação ficam coerentes com as entregas. Não publica eventos.
 */
export async function createPublicationFixture(
  ctx: TestApp,
  options: PublicationFixtureOptions,
): Promise<PublicationFixture> {
  const { workspaceId, createdById } = options;
  const now = new Date();
  const scheduledAt = options.scheduledAt ?? null;
  const mode = options.mode ?? (scheduledAt ? 'SCHEDULED' : 'NOW');
  const media = options.mediaAssetId
    ? await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: options.mediaAssetId } })
    : await createPublicationVideo(ctx, { workspaceId, uploadedById: createdById });

  const publication = await ctx.prisma.publication.create({
    data: {
      workspaceId,
      createdById,
      mediaAssetId: media.id,
      batchId: options.batchId ?? null,
      baseText: options.baseText ?? `Texto-base ${next()}`,
      mode,
      scheduledAt,
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    },
  });

  const destinations = [...new Set(options.targets.map((target) => target.destination))];
  const textInputs = options.texts ?? destinations.map((destination): FixtureTextInput => ({ destination }));
  const texts: PublicationText[] = [];
  for (const text of textInputs) {
    texts.push(
      await ctx.prisma.publicationText.create({
        data: {
          publicationId: publication.id,
          destination: text.destination,
          title:
            text.title === undefined
              ? text.destination.startsWith('YOUTUBE')
                ? 'Título de teste'
                : null
              : text.title,
          body: text.body ?? `Legenda para ${text.destination}`,
          options: (text.options ?? {}) as Prisma.InputJsonObject,
          aiGenerated: text.aiGenerated ?? false,
          edited: text.edited ?? false,
        },
      }),
    );
  }

  const targets: PublicationTarget[] = [];
  for (const input of options.targets) {
    const {
      profileId,
      destination,
      status = 'SCHEDULED',
      options: ownOptions,
      platformState,
      ...columns
    } = input;
    targets.push(
      await ctx.prisma.publicationTarget.create({
        data: {
          workspaceId,
          publicationId: publication.id,
          profileId,
          destination,
          network: DESTINATION_NETWORK[destination],
          status,
          dueAt: scheduledAt ?? now,
          ...defaultsFor(status, now, next()),
          ...columns,
          options: (ownOptions ?? {}) as Prisma.InputJsonObject,
          ...(platformState ? { platformState: platformState as Prisma.InputJsonObject } : {}),
        },
      }),
    );
  }

  const derived = derivePublicationState(mode, targets);
  const updated = await ctx.prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: derived.status,
      targetsTotal: derived.targetsTotal,
      targetsPublished: derived.targetsPublished,
      targetsFailed: derived.targetsFailed,
      firstPublishedAt: derived.firstPublishedAt,
      finishedAt: derived.finished ? now : null,
    },
  });
  return { publication: updated, media, texts, targets };
}
