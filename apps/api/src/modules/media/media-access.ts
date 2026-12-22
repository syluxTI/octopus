import { Injectable } from '@nestjs/common';
import { GLOBAL_PREFIX } from '../../app.setup.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { StorageService } from '../../infra/storage/storage.service.js';
import { StorageError } from '../../infra/storage/storage.types.js';
import type { PublishMedia } from '../../providers/provider.types.js';

/**
 * ACESSO AO VÍDEO PARA PUBLICAR — costura entre a mídia (Onda 3, `api-midia`) e o worker de publicação.
 * Pertence à coordenação. Só depende do registro `MediaAsset` e do armazenamento, não do fluxo de envio.
 */

/** "/api/v1/media/<id>/content" — endereço da prévia do vídeo (contrato de mídia). */
export function mediaContentUrl(mediaAssetId: string): string {
  return `/${GLOBAL_PREFIX}/media/${mediaAssetId}/content`;
}

/** "/api/v1/media/<id>/thumbnail?v=<carimbo>" ou null enquanto a miniatura não existe. */
export function mediaThumbnailUrl(asset: {
  id: string;
  thumbnailKey: string | null;
  updatedAt: Date;
}): string | null {
  if (!asset.thumbnailKey) return null;
  return `/${GLOBAL_PREFIX}/media/${asset.id}/thumbnail?v=${asset.updatedAt.getTime().toString(36)}`;
}

/**
 * O ARQUIVO do vídeo foi removido para liberar espaço (decisão P6, `MediaAsset.purgedAt`). É o erro que sai de
 * `openStream`/`getPublicUrl` quando a remoção acontece DEPOIS de `forPublishing` ter aberto o vídeo (a entrega
 * já estava em andamento). Não adianta tentar de novo: quem publica deve encerrar a entrega como erro de
 * conteúdo, com `message` (texto pronto para o usuário). Reconheça por `instanceof MediaPurgedError` ou por
 * `error.code === 'MEDIA_PURGED'`.
 */
export class MediaPurgedError extends Error {
  readonly code = 'MEDIA_PURGED';

  constructor(readonly mediaAssetId: string) {
    super(
      'O arquivo deste vídeo foi removido para liberar espaço e não pode mais ser publicado. ' +
        'Envie o vídeo de novo e crie outra publicação.',
    );
    this.name = 'MediaPurgedError';
  }
}

/** Por que `forPublishing` devolveu null (para quem publica montar o motivo da falha). */
export type MediaUnavailableReason = 'NOT_FOUND' | 'NOT_READY' | 'PURGED';

@Injectable()
export class MediaAccess {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Abre um vídeo para os adaptadores das redes. Devolve null se o vídeo não existe, não está READY, está sem
   * as propriedades lidas na validação ou teve o arquivo removido para liberar espaço (`unavailableReason` diz
   * qual foi o caso). NÃO filtra por área de trabalho: quem chama chegou ao vídeo por uma
   * entrega (o worker) e já está na área certa.
   */
  async forPublishing(mediaAssetId: string): Promise<PublishMedia | null> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: mediaAssetId },
      select: {
        status: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
        durationMs: true,
        width: true,
        height: true,
        storageKey: true,
        purgedAt: true,
      },
    });
    if (!asset || asset.status !== 'READY' || asset.purgedAt) return null;
    if (asset.durationMs === null || asset.width === null || asset.height === null) return null;

    const { storageKey } = asset;
    return {
      fileName: asset.originalName,
      mimeType: asset.mimeType,
      sizeBytes: Number(asset.sizeBytes),
      durationMs: asset.durationMs,
      width: asset.width,
      height: asset.height,
      openStream: async (range) => {
        try {
          return (await this.storage.getObjectStream(storageKey, range)).stream;
        } catch (error) {
          // O arquivo sumiu: se foi a limpeza por espaço, o erro diz isso (e não "arquivo não encontrado").
          if (
            error instanceof StorageError &&
            error.code === 'NOT_FOUND' &&
            (await this.isPurged(mediaAssetId))
          ) {
            throw new MediaPurgedError(mediaAssetId);
          }
          throw error;
        }
      },
      getPublicUrl: async (ttlSeconds) => {
        // O endereço assinado é montado sem consultar o bucket: sem esta conferência a rede receberia um link morto.
        if (await this.isPurged(mediaAssetId)) throw new MediaPurgedError(mediaAssetId);
        return this.storage.getSignedReadUrl(storageKey, ttlSeconds);
      },
    };
  }

  /** Motivo de um vídeo não poder ser publicado, ou null se ele pode. */
  async unavailableReason(mediaAssetId: string): Promise<MediaUnavailableReason | null> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: mediaAssetId },
      select: { status: true, purgedAt: true },
    });
    if (!asset) return 'NOT_FOUND';
    if (asset.purgedAt) return 'PURGED';
    return asset.status === 'READY' ? null : 'NOT_READY';
  }

  private async isPurged(mediaAssetId: string): Promise<boolean> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: mediaAssetId },
      select: { purgedAt: true },
    });
    return Boolean(asset?.purgedAt);
  }
}
