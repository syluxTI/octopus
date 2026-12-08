import { Injectable } from '@nestjs/common';
import { GLOBAL_PREFIX } from '../../app.setup.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { StorageService } from '../../infra/storage/storage.service.js';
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

@Injectable()
export class MediaAccess {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Abre um vídeo para os adaptadores das redes. Devolve null se o vídeo não existe, não está READY ou está sem
   * as propriedades lidas na validação. NÃO filtra por área de trabalho: quem chama chegou ao vídeo por uma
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
      },
    });
    if (!asset || asset.status !== 'READY') return null;
    if (asset.durationMs === null || asset.width === null || asset.height === null) return null;

    const { storageKey } = asset;
    return {
      fileName: asset.originalName,
      mimeType: asset.mimeType,
      sizeBytes: Number(asset.sizeBytes),
      durationMs: asset.durationMs,
      width: asset.width,
      height: asset.height,
      openStream: async (range) => (await this.storage.getObjectStream(storageKey, range)).stream,
      getPublicUrl: (ttlSeconds) => this.storage.getSignedReadUrl(storageKey, ttlSeconds),
    };
  }
}
