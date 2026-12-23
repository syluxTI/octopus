import {
  type Destination,
  DESTINATIONS,
  type DestinationText,
  type Publication as PublicationDto,
  type PublicationDetail,
  type PublicationMetrics,
  type PublicationTarget as TargetDto,
  resolveTargetOptions,
  type TargetCounts,
  TARGET_STATUS_GROUP,
  type TargetStatus,
} from '@octopus/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { mediaContentUrl, mediaThumbnailUrl } from '../media/media-access.js';

/**
 * O que a tela pode ver de uma publicação. `platformState` e `externalId` das entregas não entram nestes
 * `select`: são detalhes do envio, não da tela. `errorCode` entra só como código curto (nunca a resposta da rede).
 */
export const publicationViewSelect = {
  id: true,
  workspaceId: true,
  batchId: true,
  baseText: true,
  mode: true,
  scheduledAt: true,
  status: true,
  varyTextPerProfile: true,
  staggerMinutes: true,
  createdAt: true,
  firstPublishedAt: true,
  finishedAt: true,
  mediaAsset: {
    select: {
      id: true,
      originalName: true,
      thumbnailKey: true,
      updatedAt: true,
      durationMs: true,
      purgedAt: true,
    },
  },
  createdBy: { select: { name: true } },
} as const satisfies Prisma.PublicationSelect;
export type PublicationView = Prisma.PublicationGetPayload<{ select: typeof publicationViewSelect }>;

export const targetViewSelect = {
  id: true,
  destination: true,
  status: true,
  dueAt: true,
  attempts: true,
  errorKind: true,
  errorCode: true,
  errorMessage: true,
  skippedReason: true,
  publishedAt: true,
  finishedAt: true,
  permalink: true,
  options: true,
  textTitle: true,
  textBody: true,
  views: true,
  likes: true,
  comments: true,
  shares: true,
  saves: true,
  metricsAt: true,
  profile: {
    select: {
      id: true,
      kind: true,
      network: true,
      name: true,
      username: true,
      avatarUrl: true,
      blockId: true,
      block: { select: { name: true } },
    },
  },
} as const satisfies Prisma.PublicationTargetSelect;
export type TargetView = Prisma.PublicationTargetGetPayload<{ select: typeof targetViewSelect }>;

export const textViewSelect = {
  destination: true,
  title: true,
  body: true,
  options: true,
  aiGenerated: true,
  edited: true,
} as const satisfies Prisma.PublicationTextSelect;
export type TextView = Prisma.PublicationTextGetPayload<{ select: typeof textViewSelect }>;

export const publicationDetailSelect = {
  ...publicationViewSelect,
  texts: { select: textViewSelect },
  targets: { select: targetViewSelect },
} as const satisfies Prisma.PublicationSelect;
export type PublicationDetailView = Prisma.PublicationGetPayload<{ select: typeof publicationDetailSelect }>;

/** Números de uma publicação que saem das entregas (contadores por grupo, destinos e métricas somadas). */
export interface PublicationSummary {
  counts: TargetCounts;
  destinations: Destination[];
  metrics: PublicationMetrics;
}

const METRIC_FIELDS = ['views', 'likes', 'comments', 'shares', 'saves'] as const;
type MetricField = (typeof METRIC_FIELDS)[number];
type MetricSource = Record<MetricField, number | null> & { metricsAt: Date | null };

const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const destinationIndex = (destination: Destination): number => DESTINATIONS.indexOf(destination);

/** Destinos na ordem das telas, sem repetição. */
export function orderDestinations(destinations: Iterable<Destination>): Destination[] {
  return [...new Set(destinations)].sort((a, b) => destinationIndex(a) - destinationIndex(b));
}

export function emptyCounts(): TargetCounts {
  return { total: 0, queue: 0, published: 0, failed: 0, other: 0 };
}

/** Soma `amount` entregas de uma situação no grupo certo (RF-14: na fila | publicado | com erro | à parte). */
export function addToCounts(counts: TargetCounts, status: TargetStatus, amount = 1): void {
  counts.total += amount;
  const group = TARGET_STATUS_GROUP[status];
  if (group === 'QUEUE') counts.queue += amount;
  else if (group === 'PUBLISHED') counts.published += amount;
  else if (group === 'ERROR') counts.failed += amount;
  else counts.other += amount;
}

export function emptyMetrics(): PublicationMetrics {
  return { views: null, likes: null, comments: null, shares: null, saves: null, updatedAt: null };
}

/** JSON do banco como registro de opções ({} quando vazio, nulo ou em formato inesperado). */
export function asOptionsRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Soma dos números das entregas; null quando nenhuma tem aquele número; `updatedAt` = coleta mais recente. */
export function sumMetrics(sources: readonly MetricSource[]): PublicationMetrics {
  const totals: Record<MetricField, number | null> = {
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
  };
  let updatedAt: Date | null = null;
  for (const source of sources) {
    for (const field of METRIC_FIELDS) {
      const value = source[field];
      if (value !== null) totals[field] = (totals[field] ?? 0) + value;
    }
    if (source.metricsAt && (!updatedAt || source.metricsAt > updatedAt)) updatedAt = source.metricsAt;
  }
  return { ...totals, updatedAt: updatedAt?.toISOString() ?? null };
}

export function summarizeTargets(
  targets: readonly (MetricSource & { status: TargetStatus; destination: Destination })[],
): PublicationSummary {
  const counts = emptyCounts();
  for (const target of targets) addToCounts(counts, target.status);
  return {
    counts,
    destinations: orderDestinations(targets.map((target) => target.destination)),
    metrics: sumMetrics(targets),
  };
}

export function toPublicationDto(row: PublicationView, summary: PublicationSummary): PublicationDto {
  return {
    id: row.id,
    batchId: row.batchId,
    baseText: row.baseText,
    mode: row.mode,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    status: row.status,
    varyTextPerProfile: row.varyTextPerProfile,
    staggerMinutes: row.staggerMinutes,
    media: {
      id: row.mediaAsset.id,
      originalName: row.mediaAsset.originalName,
      thumbnailUrl: mediaThumbnailUrl(row.mediaAsset),
      contentUrl: mediaContentUrl(row.mediaAsset.id),
      durationMs: row.mediaAsset.durationMs,
      purgedAt: row.mediaAsset.purgedAt?.toISOString() ?? null,
    },
    destinations: summary.destinations,
    counts: summary.counts,
    metrics: summary.metrics,
    createdByName: row.createdBy.name,
    createdAt: row.createdAt.toISOString(),
    firstPublishedAt: row.firstPublishedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export function toTextDto(row: TextView): DestinationText {
  return {
    destination: row.destination,
    title: row.title,
    body: row.body,
    options: asOptionsRecord(row.options),
    aiGenerated: row.aiGenerated,
    edited: row.edited,
  };
}

/**
 * `options` = opções EFETIVAS da entrega (as do destino com as do perfil por cima, com os padrões). Se o que
 * está gravado não fechar no schema (não deveria: a criação confere), mostra o que há, sem os padrões.
 */
export function toTargetDto(row: TargetView, textOptions: Record<string, unknown>): TargetDto {
  const ownOptions = asOptionsRecord(row.options);
  const resolved = resolveTargetOptions(row.destination, textOptions, ownOptions);
  return {
    id: row.id,
    destination: row.destination,
    profile: {
      id: row.profile.id,
      kind: row.profile.kind,
      network: row.profile.network,
      name: row.profile.name,
      username: row.profile.username,
      avatarUrl: row.profile.avatarUrl,
      blockId: row.profile.blockId,
      blockName: row.profile.block?.name ?? null,
    },
    status: row.status,
    dueAt: row.dueAt.toISOString(),
    attempts: row.attempts,
    errorKind: row.errorKind,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    skippedReason: row.skippedReason,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    permalink: row.permalink,
    options: resolved.success ? resolved.options : { ...textOptions, ...ownOptions },
    // Texto próprio do perfil (variação por perfil); null = vale o texto do destino.
    text: row.textBody !== null ? { title: row.textTitle, body: row.textBody } : null,
    metrics: {
      views: row.views,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      saves: row.saves,
      updatedAt: row.metricsAt?.toISOString() ?? null,
    },
  };
}

/** Detalhe: textos e entregas na ordem dos destinos das telas; dentro do destino, por nome do perfil. */
export function toPublicationDetailDto(row: PublicationDetailView): PublicationDetail {
  const texts = [...row.texts].sort(
    (a, b) => destinationIndex(a.destination) - destinationIndex(b.destination),
  );
  const textOptions = new Map(texts.map((text) => [text.destination, asOptionsRecord(text.options)]));
  const targets = [...row.targets].sort(
    (a, b) =>
      destinationIndex(a.destination) - destinationIndex(b.destination) ||
      NAME_ORDER.compare(a.profile.name, b.profile.name) ||
      a.id.localeCompare(b.id),
  );
  return {
    ...toPublicationDto(row, summarizeTargets(row.targets)),
    texts: texts.map(toTextDto),
    targets: targets.map((target) => toTargetDto(target, textOptions.get(target.destination) ?? {})),
  };
}
