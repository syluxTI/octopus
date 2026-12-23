import { checkMediaCompatibility, DESTINATIONS, type MediaAsset as MediaAssetDto } from '@octopus/shared';
import { AppException } from '../../common/app-exception.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { DbClient } from '../../infra/prisma/prisma.service.js';
import { mediaContentUrl, mediaThumbnailUrl } from './media-access.js';

/** Colunas que o módulo lê de um vídeo: as da resposta e as de uso interno (chaves do armazenamento, envio). */
export const mediaSelect = {
  id: true,
  workspaceId: true,
  originalName: true,
  storageKey: true,
  sizeBytes: true,
  mimeType: true,
  status: true,
  rejectionReason: true,
  durationMs: true,
  width: true,
  height: true,
  fps: true,
  videoCodec: true,
  audioCodec: true,
  thumbnailKey: true,
  uploadState: true,
  purgedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { publications: true } },
} as const satisfies Prisma.MediaAssetSelect;

export type MediaRow = Prisma.MediaAssetGetPayload<{ select: typeof mediaSelect }>;

export const MEDIA_NOT_FOUND_MESSAGE = 'Vídeo não encontrado.';

/**
 * Busca um vídeo DENTRO da área de trabalho ativa. Vídeo de outra área responde 404, igual a um que não existe
 * (não se confirma a existência de dados de outro cliente).
 */
export async function findMedia(db: DbClient, workspaceId: string, id: string): Promise<MediaRow> {
  const row = await db.mediaAsset.findFirst({ where: { id, workspaceId }, select: mediaSelect });
  if (!row) throw new AppException('NOT_FOUND', 404, MEDIA_NOT_FOUND_MESSAGE);
  return row;
}

/**
 * Vídeo para as rotas de ARQUIVO (prévia e miniatura). Elas são abertas por `<video>` e `<img>`, que não enviam o
 * cabeçalho da área de trabalho: o ADMIN, que opera em qualquer área, abre o arquivo de qualquer uma; os demais
 * perfis, só os da própria área. As rotas de dados continuam usando `findMedia`, pela área ativa.
 */
export async function findMediaForFile(
  db: DbClient,
  auth: { user: { role: string }; workspace: { id: string } },
  id: string,
): Promise<MediaRow> {
  const where = auth.user.role === 'ADMIN' ? { id } : { id, workspaceId: auth.workspace.id };
  const row = await db.mediaAsset.findFirst({ where, select: mediaSelect });
  if (!row) throw new AppException('NOT_FOUND', 404, MEDIA_NOT_FOUND_MESSAGE);
  return row;
}

/** Monta a resposta do contrato. As chaves do armazenamento e o estado do envio nunca saem daqui. */
export function toMediaAssetDto(row: MediaRow): MediaAssetDto {
  const sizeBytes = Number(row.sizeBytes);
  const { durationMs } = row;
  return {
    id: row.id,
    originalName: row.originalName,
    sizeBytes,
    mimeType: row.mimeType,
    status: row.status,
    rejectionReason: row.rejectionReason,
    durationMs,
    width: row.width,
    height: row.height,
    fps: row.fps,
    videoCodec: row.videoCodec,
    audioCodec: row.audioCodec,
    thumbnailUrl: mediaThumbnailUrl(row),
    contentUrl: mediaContentUrl(row.id),
    publicationCount: row._count.publications,
    compatibility:
      // Vídeo sem arquivo não pode ser reutilizado: não há o que conferir contra os destinos.
      row.status === 'READY' && durationMs !== null && row.purgedAt === null
        ? DESTINATIONS.map((destination) => {
            const { ok, reasons } = checkMediaCompatibility(destination, { durationMs, sizeBytes });
            return { destination, ok, reasons };
          })
        : [],
    purgedAt: row.purgedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
