import {
  DESTINATION_NETWORK,
  NETWORK_PROFILE_KIND,
  type Destination,
  type PublicationBatchResponse,
  type PublicationDetail,
  type PublicationTarget,
} from '@octopus/shared';
import { countTargets } from './tracking';

/** Dados de exemplo dos testes do acompanhamento, sempre no formato do contrato (contracts/publications.ts). */

const id = (group: string, index: number): string =>
  `${group}-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const BATCH_ID = id('ba000000', 1);
export const publicationId = (index = 1): string => id('d0000000', index);
export const targetId = (index: number): string => id('e0000000', index);
export const profileId = (index: number): string => id('a0000000', index);
export const blockId = (index: number): string => id('b0000000', index);

export const BLOCK_AURORA = { id: blockId(1), name: 'Clínica Aurora' } as const;
export const BLOCK_CENTRO = { id: blockId(2), name: 'Loja Centro' } as const;

const NO_METRICS = { views: null, likes: null, comments: null, shares: null, saves: null, updatedAt: null };

export interface TargetFixtureInput extends Partial<Omit<PublicationTarget, 'profile'>> {
  /** Número que dá o id da entrega e o do perfil (padrão 1). */
  index?: number;
  profile?: Partial<PublicationTarget['profile']>;
}

/** Uma entrega; por padrão, Instagram da Clínica Aurora na fila. O perfil acompanha a rede do destino. */
export function targetFixture(input: TargetFixtureInput = {}): PublicationTarget {
  const { index = 1, profile, ...overrides } = input;
  const destination: Destination = overrides.destination ?? 'INSTAGRAM_REELS';
  const network = DESTINATION_NETWORK[destination];
  return {
    id: targetId(index),
    destination,
    status: 'QUEUED',
    dueAt: '2026-12-02T15:00:00.000Z',
    attempts: 0,
    errorKind: null,
    errorMessage: null,
    skippedReason: null,
    publishedAt: null,
    permalink: null,
    options: {},
    metrics: NO_METRICS,
    ...overrides,
    profile: {
      id: profileId(index),
      kind: NETWORK_PROFILE_KIND[network],
      network,
      name: BLOCK_AURORA.name,
      username: null,
      avatarUrl: null,
      blockId: BLOCK_AURORA.id,
      blockName: BLOCK_AURORA.name,
      ...profile,
    },
  };
}

/** Uma publicação "publicar agora"; os contadores saem das entregas, a menos que sejam informados. */
export function publicationFixture(overrides: Partial<PublicationDetail> = {}): PublicationDetail {
  const targets = overrides.targets ?? [targetFixture()];
  return {
    id: publicationId(1),
    batchId: BATCH_ID,
    baseText:
      'Dezembro chegou com agenda aberta para avaliação gratuita. Chama no direct e garanta o seu horário!',
    mode: 'NOW',
    scheduledAt: null,
    status: 'PROCESSING',
    media: {
      id: id('f0000000', 1),
      originalName: 'promo-dezembro.mp4',
      thumbnailUrl: null,
      contentUrl: `/api/v1/media/${id('f0000000', 1)}/content`,
      durationMs: 28_000,
    },
    destinations: [...new Set(targets.map((target) => target.destination))],
    counts: countTargets(targets),
    metrics: NO_METRICS,
    createdByName: 'Rafael Monteiro',
    createdAt: '2026-12-02T14:55:00.000Z',
    firstPublishedAt: null,
    finishedAt: null,
    texts: [],
    ...overrides,
    targets,
  };
}

export function batchFixture(
  publications: PublicationDetail[] = [publicationFixture()],
): PublicationBatchResponse {
  return { batchId: BATCH_ID, publications };
}

// ── Cenário com todas as situações (os testes usam "agora" = 02/12/2026 às 12:00 em Brasília) ─────────────────
export const T = {
  published: targetId(1),
  failedContent: targetId(2),
  retryPending: targetId(3),
  waitingLimit: targetId(4),
  skipped: targetId(5),
  queued: targetId(6),
  publishing: targetId(7),
  failedAuth: targetId(8),
  canceled: targetId(9),
} as const;

export const POST_URL = 'https://www.instagram.com/reel/C9octopus/';

/** Motivo da espera como o worker grava em `errorMessage` de uma entrega em WAITING_LIMIT. */
export const LIMIT_MESSAGE =
  'O limite diário de 90 envios do Octopus ao YouTube foi atingido. A entrega volta para a fila sozinha em 02/12/2026 13:00.';
/** Motivo que o worker grava quando o perfil foi desligado na aba Conexões antes do envio (errorKind PERMISSION). */
export const DISABLED_MESSAGE =
  'O perfil Clínica Aurora foi desligado na aba Conexões antes do envio. Ligue o perfil e reenvie.';

/** Nove entregas em dois blocos, uma em cada situação que a tela precisa explicar. */
export function everySituationTargets(): PublicationTarget[] {
  const centro = { blockId: BLOCK_CENTRO.id, blockName: BLOCK_CENTRO.name, name: BLOCK_CENTRO.name };
  return [
    targetFixture({
      index: 1,
      destination: 'INSTAGRAM_REELS',
      status: 'PUBLISHED',
      publishedAt: '2026-12-02T14:58:00.000Z',
      permalink: POST_URL,
      profile: { username: 'clinicaaurora' },
    }),
    targetFixture({
      index: 2,
      destination: 'TIKTOK_VIDEO',
      status: 'FAILED',
      attempts: 1,
      errorKind: 'CONTENT',
      errorMessage: 'O TikTok recusou o vídeo: duração acima do limite desta conta.',
      profile: { username: 'clinica.aurora' },
    }),
    targetFixture({
      index: 3,
      destination: 'FACEBOOK_REELS',
      status: 'SCHEDULED',
      attempts: 2,
      dueAt: '2026-12-02T15:07:00.000Z',
      errorKind: 'TRANSIENT',
      errorMessage: 'O Facebook demorou demais para responder.',
    }),
    targetFixture({
      index: 4,
      destination: 'YOUTUBE_SHORTS',
      status: 'WAITING_LIMIT',
      dueAt: '2026-12-02T16:00:00.000Z',
      errorKind: 'RATE_LIMIT',
      errorMessage: LIMIT_MESSAGE,
      profile: { name: 'Canal Aurora', username: '@canalaurora' },
    }),
    targetFixture({
      index: 5,
      destination: 'YOUTUBE_VIDEO',
      status: 'SKIPPED',
      skippedReason: 'Entrega dispensada antes do envio.',
      // mesmo canal da entrega de Shorts (YouTube + Shorts são dois envios; esta foi dispensada por outro motivo)
      profile: { id: profileId(4), name: 'Canal Aurora', username: '@canalaurora' },
    }),
    targetFixture({
      index: 6,
      destination: 'INSTAGRAM_REELS',
      status: 'QUEUED',
      profile: { ...centro, username: 'lojacentro' },
    }),
    targetFixture({ index: 7, destination: 'TIKTOK_VIDEO', status: 'PUBLISHING', profile: centro }),
    targetFixture({
      index: 8,
      destination: 'FACEBOOK_REELS',
      status: 'FAILED',
      attempts: 1,
      errorKind: 'AUTH',
      errorMessage: 'O acesso a esta página expirou.',
      profile: centro,
    }),
    targetFixture({
      index: 9,
      destination: 'YOUTUBE_SHORTS',
      status: 'CANCELED',
      profile: { ...centro, name: 'Canal Centro' },
    }),
  ];
}

/**
 * Publicação grande: `blocks` blocos × 5 destinos. As entregas de índice em `failed` (contado a partir de 1)
 * falham; as demais ficam na situação `status`.
 */
export function largePublication(
  blocks: number,
  options: { failed?: number[]; status?: PublicationTarget['status'] } = {},
): PublicationDetail {
  const destinations: Destination[] = [
    'INSTAGRAM_REELS',
    'TIKTOK_VIDEO',
    'FACEBOOK_REELS',
    'YOUTUBE_VIDEO',
    'YOUTUBE_SHORTS',
  ];
  const status = options.status ?? 'QUEUED';
  const targets: PublicationTarget[] = [];
  for (let block = 1; block <= blocks; block += 1) {
    const name = `Unidade ${String(block).padStart(2, '0')}`;
    destinations.forEach((destination) => {
      const index = targets.length + 1;
      const failed = options.failed?.includes(index) ?? false;
      targets.push(
        targetFixture({
          index,
          destination,
          status: failed ? 'FAILED' : status,
          ...(failed ? { errorKind: 'UNKNOWN' as const, errorMessage: `Falha na entrega ${index}.` } : {}),
          ...(status === 'PUBLISHED' && !failed ? { publishedAt: '2026-12-02T14:58:00.000Z' } : {}),
          profile: { name, blockId: blockId(100 + block), blockName: name },
        }),
      );
    });
  }
  return publicationFixture({ targets });
}
