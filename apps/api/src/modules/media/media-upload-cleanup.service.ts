import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { SchedulerService } from '../../worker/scheduler.service.js';
import { MediaFilesService } from './media-files.service.js';
import { readUploadState } from './upload-state.js';

const HOUR_MS = 3_600_000;
/** De quanto em quanto tempo o agendador procura envios vencidos. */
export const UPLOAD_CLEANUP_INTERVAL_SECONDS = 600;
/**
 * Uma conclusão (`complete`) leva segundos ou poucos minutos. Um vídeo há mais tempo que isto em PROCESSING é de
 * um processo que morreu no meio: volta para UPLOADING, onde o `complete` pode ser repetido até o prazo do envio.
 */
export const STALLED_COMPLETION_MINUTES = 30;
const PAGE_SIZE = 200;

/**
 * Limpeza periódica (no worker) dos envios que não terminaram: depois de MEDIA_UPLOAD_TTL_HOURS o envio em
 * partes é abortado no armazenamento e o registro UPLOADING é removido. Sem isso, envios abandonados (aba
 * fechada, conexão perdida) ocupariam disco para sempre.
 */
@Injectable()
export class MediaUploadCleanupService implements OnModuleInit {
  private readonly logger = new Logger(MediaUploadCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly scheduler: SchedulerService,
    private readonly files: MediaFilesService,
  ) {}

  onModuleInit(): void {
    this.scheduler.registerJob({
      name: 'media.uploads.cleanup',
      intervalSeconds: UPLOAD_CLEANUP_INTERVAL_SECONDS,
      lockTtlSeconds: 60,
      run: async () => {
        const recovered = await this.recoverStalled();
        if (recovered > 0) this.logger.warn(`Conclusões interrompidas devolvidas ao envio: ${recovered}`);
        const removed = await this.removeExpired();
        if (removed > 0) this.logger.log(`Envios vencidos descartados: ${removed}`);
      },
    });
  }

  /** Devolve a UPLOADING os vídeos presos em PROCESSING. Devolve quantos. */
  async recoverStalled(now: Date = new Date()): Promise<number> {
    const limit = new Date(now.getTime() - STALLED_COMPLETION_MINUTES * 60_000);
    const result = await this.prisma.mediaAsset.updateMany({
      where: { status: 'PROCESSING', updatedAt: { lt: limit } },
      data: { status: 'UPLOADING' },
    });
    return result.count;
  }

  /**
   * Descarta os envios UPLOADING vencidos, de todas as áreas (é manutenção do sistema, não uma consulta de
   * usuário). Devolve quantos descartou.
   */
  async removeExpired(now: Date = new Date()): Promise<number> {
    const ttlMs = this.config.env.MEDIA_UPLOAD_TTL_HOURS * HOUR_MS;
    let removed = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.mediaAsset.findMany({
        where: { status: 'UPLOADING', ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, storageKey: true, uploadState: true, createdAt: true },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
      });
      for (const asset of page) {
        // O prazo é o gravado no envio; sem ele (registro fora do formato), vale a criação + o prazo configurado.
        const expiresAt =
          readUploadState(asset.uploadState)?.expiresAt ??
          new Date(asset.createdAt.getTime() + ttlMs).toISOString();
        if (new Date(expiresAt).getTime() > now.getTime()) continue;
        // Só apaga se continua UPLOADING: uma conclusão que começou agora fica com o vídeo.
        const deleted = await this.prisma.mediaAsset.deleteMany({
          where: { id: asset.id, status: 'UPLOADING' },
        });
        if (deleted.count === 0) continue;
        await this.files.discard(asset);
        removed += 1;
      }
      if (page.length < PAGE_SIZE) return removed;
      cursor = page.at(-1)?.id;
    }
  }
}
