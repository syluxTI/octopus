import {
  DESTINATIONS,
  type Block,
  type MediaAsset,
  type PublicationDetail,
  type UploadSession,
} from '@octopus/shared';
import {
  BLOCK_CENTRO,
  blockFixture,
  connectionFixture,
  fanpagesFixture,
  profileFixture,
  profileId,
} from '@/features/connections/fixtures';

/** Dados de exemplo dos testes da aba Publicar, sempre no formato do contrato (media.ts e publications.ts). */

const id = (group: string, index: number): string => `${group}-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const mediaId = (index = 1): string => id('d0000000', index);
export const publicationId = (index = 1): string => id('e0000000', index);
export const BATCH_ID = id('f0000000', 1);

/** Perfis do cenário de `publishBlocksFixture`. */
export const INSTAGRAM_AURORA = profileId('INSTAGRAM');
export const TIKTOK_AURORA = profileId('TIKTOK');
export const YOUTUBE_AURORA = profileId('YOUTUBE');
export const FANPAGE_1 = profileId('FACEBOOK', 1);
export const FANPAGE_2 = profileId('FACEBOOK', 2);
export const INSTAGRAM_CENTRO = profileId('INSTAGRAM', 2);
export const TIKTOK_CENTRO = profileId('TIKTOK', 2);

/** Vídeo vertical aprovado, de 42 s, aceito pelos cinco destinos. Antigo o bastante para não esperar miniatura. */
export function mediaFixture(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const assetId = overrides.id ?? mediaId();
  return {
    id: assetId,
    originalName: 'lancamento.mp4',
    sizeBytes: 12_500_000,
    mimeType: 'video/mp4',
    status: 'READY',
    rejectionReason: null,
    durationMs: 42_000,
    width: 1080,
    height: 1920,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    thumbnailUrl: `/api/v1/media/${assetId}/thumbnail?v=1`,
    contentUrl: `/api/v1/media/${assetId}/content`,
    publicationCount: 0,
    compatibility: DESTINATIONS.map((destination) => ({ destination, ok: true, reasons: [] })),
    createdAt: '2026-11-20T12:00:00.000Z',
    ...overrides,
  };
}

export function uploadSessionFixture(overrides: Partial<UploadSession> = {}): UploadSession {
  const partCount = overrides.partCount ?? 3;
  return {
    id: mediaId(),
    partSize: 4,
    partCount,
    parts: Array.from({ length: partCount }, (_, index) => ({ partNumber: index + 1, uploadUrl: null })),
    expiresAt: '2026-12-03T15:00:00.000Z',
    ...overrides,
  };
}

/** Publicação já feita (origem do "Reutilizar"). */
export function publicationDetailFixture(overrides: Partial<PublicationDetail> = {}): PublicationDetail {
  const media = mediaFixture();
  return {
    id: publicationId(),
    batchId: BATCH_ID,
    baseText: 'Semana de avaliação gratuita na Clínica Aurora.',
    mode: 'NOW',
    scheduledAt: null,
    status: 'PUBLISHED',
    media: {
      id: media.id,
      originalName: media.originalName,
      thumbnailUrl: media.thumbnailUrl,
      contentUrl: media.contentUrl,
      durationMs: media.durationMs,
    },
    destinations: ['INSTAGRAM_REELS'],
    counts: { total: 1, queue: 0, published: 1, failed: 0, other: 0 },
    metrics: { views: null, likes: null, comments: null, shares: null, saves: null, updatedAt: null },
    createdByName: 'Rafael Monteiro',
    createdAt: '2026-11-28T15:00:00.000Z',
    firstPublishedAt: '2026-11-28T15:01:00.000Z',
    finishedAt: '2026-11-28T15:02:00.000Z',
    texts: [],
    targets: [],
    ...overrides,
  };
}

/**
 * Cenário da aba Publicar: Clínica Aurora com Instagram, TikTok, YouTube e duas fanpages, tudo ativo; Loja Centro
 * com um Instagram ativo e um TikTok com a conexão expirada (aparece, mas não pode ser marcado).
 */
export function publishBlocksFixture(): Block[] {
  const centro = { blockId: BLOCK_CENTRO.id, blockName: BLOCK_CENTRO.name };
  return [
    blockFixture({
      connections: [
        connectionFixture('FACEBOOK', { profiles: fanpagesFixture() }),
        connectionFixture('INSTAGRAM'),
        connectionFixture('TIKTOK'),
        connectionFixture('YOUTUBE'),
      ],
    }),
    blockFixture({
      ...BLOCK_CENTRO,
      position: 1,
      createdAt: '2026-11-20T12:00:00.000Z',
      connections: [
        connectionFixture('INSTAGRAM', {
          id: id('c0000000', 12),
          blockId: BLOCK_CENTRO.id,
          displayName: 'Loja Centro',
          username: 'lojacentro',
          profiles: [
            profileFixture('INSTAGRAM', {
              ...centro,
              id: INSTAGRAM_CENTRO,
              connectionId: id('c0000000', 12),
              name: 'Loja Centro',
              username: 'lojacentro',
            }),
          ],
        }),
        connectionFixture('TIKTOK', {
          id: id('c0000000', 13),
          blockId: BLOCK_CENTRO.id,
          displayName: 'Loja Centro',
          username: 'loja.centro',
          status: 'EXPIRED',
          statusReason: 'O TikTok encerrou o acesso desta conta. Reconecte para voltar a publicar.',
          profiles: [
            profileFixture('TIKTOK', {
              ...centro,
              id: TIKTOK_CENTRO,
              connectionId: id('c0000000', 13),
              name: 'Loja Centro',
              username: 'loja.centro',
              status: 'EXPIRED',
              statusReason: 'O TikTok encerrou o acesso desta conta. Reconecte para voltar a publicar.',
            }),
          ],
        }),
      ],
    }),
  ];
}

/** Arquivo de vídeo de mentira com `size` bytes (0, 1, 2...), para conferir o corte em partes. */
export function videoFile(name = 'lancamento.mp4', size = 10, type = 'video/mp4'): File {
  const bytes = Uint8Array.from({ length: size }, (_, index) => index % 251);
  return new File([bytes], name, { type });
}
