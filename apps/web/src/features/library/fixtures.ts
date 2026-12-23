import {
  PROFILE_KIND_DESTINATIONS,
  type Profile,
  type Publication,
  type PublicationDetail,
  type PublicationListResponse,
  type PublicationTarget,
} from '@octopus/shared';
import {
  BLOCK_CENTRO,
  everySituationTargets,
  POST_URL,
  profileId,
  publicationFixture,
  publicationId,
  targetFixture,
} from '@/features/publications/fixtures';

/**
 * Dados de exemplo dos testes da Biblioteca, sempre no formato do contrato (contracts/publications.ts).
 * Os testes usam "agora" = 02/12/2026 às 12:00 em Brasília (15:00 UTC).
 */

const mediaOf = (index: number, originalName: string, thumbnail = false): PublicationDetail['media'] => {
  const mediaId = `f0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    id: mediaId,
    originalName,
    thumbnailUrl: thumbnail ? `/api/v1/media/${mediaId}/thumbnail?v=3` : null,
    contentUrl: `/api/v1/media/${mediaId}/content`,
    durationMs: 28_000,
  };
};

export const PROMO = 'promo-dezembro.mp4';
export const BASTIDORES = 'bastidores.mp4';
export const DEPOIMENTO = 'depoimento-cliente.mp4';
export const OFERTA = 'oferta-relampago.mp4';
export const CANCELADA = 'campanha-cancelada.mp4';

export const TIKTOK_POST_URL = 'https://www.tiktok.com/@clinica.aurora/video/7300000000000000001';

/**
 * Perfis que se repetem entre as publicações (os mesmos de `everySituationTargets`): o Instagram e o TikTok da
 * Clínica Aurora e a fanpage da Loja Centro.
 */
export const AURORA_INSTAGRAM = { id: profileId(1), username: 'clinicaaurora' } as const;
export const AURORA_TIKTOK = { id: profileId(2), username: 'clinica.aurora' } as const;
export const CENTRO_FACEBOOK = {
  id: profileId(8),
  blockId: BLOCK_CENTRO.id,
  blockName: BLOCK_CENTRO.name,
  name: BLOCK_CENTRO.name,
} as const;

/** Enviada hoje às 11:55, ainda saindo: nove entregas, uma em cada situação. */
export const promo = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(1),
    media: mediaOf(1, PROMO),
    targets: everySituationTargets(),
    firstPublishedAt: '2026-12-02T14:58:00.000Z',
    texts: [
      {
        destination: 'INSTAGRAM_REELS',
        title: null,
        body: 'Dezembro chegou! Agenda aberta para avaliação gratuita. #clinicaaurora',
        options: {},
        aiGenerated: true,
        edited: false,
      },
      {
        destination: 'YOUTUBE_SHORTS',
        title: 'Avaliação gratuita em dezembro',
        body: 'Agenda aberta para avaliação gratuita na Clínica Aurora.',
        options: {},
        aiGenerated: true,
        edited: true,
      },
    ],
  });

/** Agendada para amanhã (03/12) às 09:00, criada hoje às 10:00. */
export const bastidores = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(2),
    batchId: null,
    baseText: 'Bastidores da gravação da campanha de dezembro.',
    mode: 'SCHEDULED',
    status: 'SCHEDULED',
    scheduledAt: '2026-12-03T12:00:00.000Z',
    createdAt: '2026-12-02T13:00:00.000Z',
    media: mediaOf(2, BASTIDORES, true),
    targets: [
      targetFixture({
        index: 21,
        status: 'SCHEDULED',
        dueAt: '2026-12-03T12:00:00.000Z',
        profile: AURORA_INSTAGRAM,
      }),
      targetFixture({
        index: 22,
        destination: 'TIKTOK_VIDEO',
        status: 'SCHEDULED',
        dueAt: '2026-12-03T12:00:00.000Z',
        profile: AURORA_TIKTOK,
      }),
    ],
  });

/** Publicada em 20/11, com o link de cada post. */
export const depoimento = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(3),
    batchId: null,
    baseText: 'Depoimento da Carla depois de três meses de tratamento.',
    status: 'PUBLISHED',
    createdAt: '2026-11-20T18:00:00.000Z',
    firstPublishedAt: '2026-11-20T18:02:00.000Z',
    finishedAt: '2026-11-20T18:05:00.000Z',
    media: mediaOf(3, DEPOIMENTO, true),
    targets: [
      targetFixture({
        index: 31,
        status: 'PUBLISHED',
        publishedAt: '2026-11-20T18:02:00.000Z',
        permalink: POST_URL,
        profile: AURORA_INSTAGRAM,
      }),
      targetFixture({
        index: 32,
        destination: 'TIKTOK_VIDEO',
        status: 'PUBLISHED',
        publishedAt: '2026-11-20T18:04:00.000Z',
        permalink: TIKTOK_POST_URL,
        profile: AURORA_TIKTOK,
      }),
    ],
  });

/** Com erro desde 10/11: a única entrega falhou. */
export const oferta = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(4),
    batchId: null,
    baseText: 'Oferta relâmpago: só hoje, 20% em todos os pacotes.',
    status: 'FAILED',
    createdAt: '2026-11-10T12:00:00.000Z',
    finishedAt: '2026-11-10T12:03:00.000Z',
    media: mediaOf(4, OFERTA),
    targets: [
      targetFixture({
        index: 41,
        destination: 'FACEBOOK_REELS',
        status: 'FAILED',
        attempts: 3,
        errorKind: 'UNKNOWN',
        errorMessage: 'O Facebook respondeu com um erro inesperado.',
        profile: CENTRO_FACEBOOK,
      }),
    ],
  });

/** Agendada em outubro e cancelada antes de sair. */
export const cancelada = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(5),
    batchId: null,
    baseText: 'Campanha de primavera (cancelada).',
    mode: 'SCHEDULED',
    status: 'CANCELED',
    scheduledAt: '2026-10-06T12:00:00.000Z',
    createdAt: '2026-10-05T15:00:00.000Z',
    finishedAt: '2026-10-05T16:00:00.000Z',
    media: mediaOf(5, CANCELADA),
    targets: [
      targetFixture({
        index: 51,
        status: 'CANCELED',
        dueAt: '2026-10-06T12:00:00.000Z',
        profile: AURORA_INSTAGRAM,
      }),
    ],
  });

/** O histórico padrão dos testes, do mais recente para o mais antigo. */
/** A publicada cujo vídeo teve o ARQUIVO removido para liberar espaço (decisão P6): a miniatura continua. */
export const depoimentoPurged = (): PublicationDetail => {
  const base = depoimento();
  return {
    ...base,
    media: {
      ...base.media,
      thumbnailUrl: `/api/v1/media/${base.media.id}/thumbnail?v=3`,
      purgedAt: '2026-12-01T06:00:00.000Z',
    },
  };
};

export const libraryPublications = (): PublicationDetail[] => [
  promo(),
  bastidores(),
  depoimento(),
  oferta(),
  cancelada(),
];

/** `count` publicações publicadas, uma por minuto a partir de hoje às 11:00 (video-01.mp4 é a mais recente). */
export function manyPublications(count: number): PublicationDetail[] {
  return Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    const createdAt = new Date(Date.parse('2026-12-02T14:00:00.000Z') - index * 60_000).toISOString();
    return publicationFixture({
      id: publicationId(100 + index),
      batchId: null,
      baseText: `Texto do vídeo ${number}.`,
      status: 'PUBLISHED',
      createdAt,
      firstPublishedAt: createdAt,
      finishedAt: createdAt,
      media: mediaOf(100 + index, `video-${number}.mp4`),
      targets: [
        targetFixture({
          index: 1000 + index,
          status: 'PUBLISHED',
          publishedAt: createdAt,
          profile: AURORA_INSTAGRAM,
        }),
      ],
    });
  });
}

/** Item da lista (GET /publications): a publicação sem os textos e sem as entregas. */
export function toListItem(detail: PublicationDetail): Publication {
  const { texts: _texts, targets: _targets, ...publication } = detail;
  return publication;
}

export function listResponse(
  items: PublicationDetail[],
  page = 1,
  pageSize = 12,
  total = items.length,
): PublicationListResponse {
  return {
    items: items.map(toListItem),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/** Perfil de GET /profiles a partir do perfil de uma entrega. */
export function profileOf(target: PublicationTarget, overrides: Partial<Profile> = {}): Profile {
  const { profile } = target;
  return {
    id: profile.id,
    blockId: profile.blockId,
    blockName: profile.blockName,
    connectionId: null,
    kind: profile.kind,
    network: profile.network,
    name: profile.name,
    username: profile.username,
    avatarUrl: profile.avatarUrl,
    url: null,
    status: 'ACTIVE',
    statusReason: null,
    enabled: true,
    connected: true,
    followerCount: null,
    destinations: [...PROFILE_KIND_DESTINATIONS[profile.kind]],
    ...overrides,
  };
}

/** Os perfis (sem repetição) que aparecem nas entregas das publicações. */
export function profilesOf(publications: readonly PublicationDetail[]): Profile[] {
  const byId = new Map<string, Profile>();
  for (const publication of publications) {
    for (const target of publication.targets) {
      if (!byId.has(target.profile.id)) byId.set(target.profile.id, profileOf(target));
    }
  }
  return [...byId.values()];
}
