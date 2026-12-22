import { Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { SystemModule } from '../system/system.module.js';
import { MediaController } from './media.controller.js';
import { MediaAccess } from './media-access.js';
import { MediaFilesService } from './media-files.service.js';
import { MediaProbeService } from './media-probe.service.js';
import { MediaService } from './media.service.js';
import { MediaStoragePurgeService } from './media-storage-purge.service.js';
import { MediaThumbnailService } from './media-thumbnail.service.js';
import { MediaUploadCleanupService } from './media-upload-cleanup.service.js';
import { MediaUploadService } from './media-upload.service.js';
import { MediaUploadsController } from './media-uploads.controller.js';

/**
 * Mídia (RF-07, RN-01): envio em partes, validação 9:16, miniatura, lista e prévia dos vídeos.
 * Contrato: packages/shared/src/contracts/media.ts. Dono: agente `api-midia` (Onda 3).
 *
 *  - MediaUploadsController / MediaUploadService: abrir o envio, receber partes, concluir (montar + validar), cancelar.
 *  - MediaController / MediaService: lista, detalhe, miniatura, prévia (Range) e exclusão.
 *  - MediaThumbnailService: consumidor da fila `midia.processar` (miniatura em segundo plano).
 *  - MediaUploadCleanupService: job do agendador que descarta envios vencidos.
 *  - MediaStoragePurgeService: job do agendador que remove o arquivo dos vídeos mais antigos quando o
 *    armazenamento chega perto do teto (decisão P6). O uso vem de `StorageUsageService` (SystemModule).
 *
 * `MediaAccess` (media-access.ts) é da coordenação e continua exportado: é por ele que o worker de publicação
 * abre o vídeo.
 */
@Module({
  imports: [WorkerModule, SystemModule],
  // As rotas fixas de /media/uploads são registradas antes das dinâmicas de /media/:id.
  controllers: [MediaUploadsController, MediaController],
  providers: [
    MediaAccess,
    MediaFilesService,
    MediaProbeService,
    MediaService,
    MediaUploadService,
    MediaThumbnailService,
    MediaUploadCleanupService,
    MediaStoragePurgeService,
  ],
  exports: [MediaAccess],
})
export class MediaModule {}
