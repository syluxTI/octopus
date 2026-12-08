import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { QUEUES } from '../../infra/amqp/topology.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { StorageService } from '../../infra/storage/storage.service.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { MediaProbeService } from './media-probe.service.js';
import { thumbnailKeyFor } from './upload-state.js';

export type ThumbnailResult = 'created' | 'skipped' | 'failed';

/**
 * Miniatura dos vídeos aprovados, em segundo plano (fila `midia.processar`, no worker).
 *
 * Idempotente: mensagem repetida de um vídeo que já tem miniatura (ou que foi apagado) não faz nada. Falha ao
 * gerar NÃO derruba o vídeo — ele continua READY, sem miniatura — e não vai para a fila morta: fica no log.
 */
@Injectable()
export class MediaThumbnailService implements OnModuleInit {
  private readonly logger = new Logger(MediaThumbnailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly probe: MediaProbeService,
    private readonly realtime: RealtimeBus,
    private readonly consumers: ConsumerRegistry,
  ) {}

  onModuleInit(): void {
    this.consumers.register(QUEUES.MEDIA_PROCESS, async ({ mediaAssetId }) => {
      await this.generate(mediaAssetId);
    });
  }

  /** Gera e grava a miniatura de um vídeo READY e avisa as telas (`media.updated`). Nunca lança. */
  async generate(mediaAssetId: string): Promise<ThumbnailResult> {
    try {
      // Sem filtro de área: a mensagem da fila só traz o id (quem a publicou já estava na área certa).
      const asset = await this.prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        select: { workspaceId: true, status: true, storageKey: true, thumbnailKey: true, durationMs: true },
      });
      if (!asset || asset.status !== 'READY' || asset.thumbnailKey) return 'skipped';

      const file = await this.storage.downloadToTempFile(asset.storageKey);
      let jpeg: Buffer;
      try {
        jpeg = await this.probe.thumbnail(file.path, asset.durationMs);
      } finally {
        await file.cleanup();
      }
      const thumbnailKey = thumbnailKeyFor(asset.storageKey);
      await this.storage.putObject(thumbnailKey, jpeg, { contentType: 'image/jpeg', size: jpeg.length });
      const updated = await this.prisma.mediaAsset.updateMany({
        where: { id: mediaAssetId, status: 'READY' },
        data: { thumbnailKey },
      });
      if (updated.count === 0) {
        // O vídeo foi apagado enquanto a miniatura era gerada.
        await this.storage.deleteObject(thumbnailKey);
        return 'skipped';
      }
      await this.realtime.publish({
        type: 'media.updated',
        workspaceId: asset.workspaceId,
        at: new Date().toISOString(),
        mediaAssetId,
      });
      return 'created';
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Miniatura não gerada para o vídeo ${mediaAssetId}: ${reason}`);
      return 'failed';
    }
  }
}
