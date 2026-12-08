import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_PART_NUMBER } from '../../infra/storage/storage.types.js';

/**
 * Estado do envio em partes, guardado em `MediaAsset.uploadState` enquanto o vídeo está UPLOADING (ou PROCESSING,
 * durante a conclusão). Some quando o envio termina. As partes recebidas NÃO ficam aqui: a fonte da verdade é o
 * armazenamento (`StorageService.listParts`), porque com S3 o navegador envia direto para o bucket.
 */
export const uploadStateSchema = z.object({
  /** Identificador do envio em partes no armazenamento. */
  uploadId: z.string().min(1),
  partSize: z.number().int().positive(),
  partCount: z.number().int().min(1).max(MAX_PART_NUMBER),
  /** Depois disso o envio incompleto é descartado. */
  expiresAt: z.iso.datetime(),
});
export type UploadState = z.infer<typeof uploadStateSchema>;

/** Lê a coluna JSON. Devolve null quando não há estado (ou ele não tem o formato esperado). */
export function readUploadState(value: unknown): UploadState | null {
  const parsed = uploadStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Divide o arquivo em partes de `configuredPartSize` bytes (a última pode ser menor). Se isso passar do limite
 * de partes do armazenamento, as partes crescem o necessário.
 */
export function planParts(
  sizeBytes: number,
  configuredPartSize: number,
): { partSize: number; partCount: number } {
  const partSize = Math.max(configuredPartSize, Math.ceil(sizeBytes / MAX_PART_NUMBER));
  return { partSize, partCount: Math.max(1, Math.ceil(sizeBytes / partSize)) };
}

/** Tamanho exato que a parte `partNumber` precisa ter (só a última é menor que `partSize`). */
export function expectedPartSize(
  upload: Pick<UploadState, 'partSize' | 'partCount'>,
  sizeBytes: number,
  partNumber: number,
): number {
  return partNumber < upload.partCount
    ? upload.partSize
    : sizeBytes - upload.partSize * (upload.partCount - 1);
}

const VIDEO_FILE_NAMES = { '.mp4': 'video.mp4', '.mov': 'video.mov' } as const;
export type MediaExtension = keyof typeof VIDEO_FILE_NAMES;
const THUMBNAIL_FILE_NAME = 'thumb.jpg';

/**
 * Chave do vídeo no armazenamento: `media/<área>/<aleatório>/video.<ext>`. Nada nela vem do nome enviado pelo
 * usuário; a extensão (de uma lista fixa) só serve de pista de formato para o ffprobe e para as redes.
 */
export function newStorageKey(workspaceId: string, extension: MediaExtension): string {
  return `media/${workspaceId}/${randomUUID()}/${VIDEO_FILE_NAMES[extension]}`;
}

/** Chave da miniatura: na mesma pasta do vídeo (dá para apagar as duas sem depender de `thumbnailKey`). */
export function thumbnailKeyFor(storageKey: string): string {
  return `${storageKey.slice(0, storageKey.lastIndexOf('/'))}/${THUMBNAIL_FILE_NAME}`;
}
