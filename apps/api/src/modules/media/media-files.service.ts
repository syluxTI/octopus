import { Injectable, Logger } from '@nestjs/common';
import { StorageService } from '../../infra/storage/storage.service.js';
import { readUploadState, thumbnailKeyFor } from './upload-state.js';

export interface MediaFilesOwner {
  id: string;
  storageKey: string;
  /** Coluna `uploadState` (se ainda houver envio em partes aberto, ele é abortado). */
  uploadState: unknown;
}

/** Arquivos de um vídeo no armazenamento: partes do envio, o vídeo montado e a miniatura. */
@Injectable()
export class MediaFilesService {
  private readonly logger = new Logger(MediaFilesService.name);

  constructor(private readonly storage: StorageService) {}

  /**
   * Apaga tudo o que pertence a um vídeo cujo registro JÁ foi removido do banco. A miniatura é apagada pela
   * chave derivada (não por `thumbnailKey`), então uma miniatura gravada no mesmo instante também sai.
   * Nunca lança: falha vai para o log — um arquivo órfão não quebra nada, e o registro já não existe.
   */
  async discard(asset: MediaFilesOwner): Promise<void> {
    const upload = readUploadState(asset.uploadState);
    const results = await Promise.allSettled([
      ...(upload ? [this.storage.abortMultipartUpload(asset.storageKey, upload.uploadId)] : []),
      this.storage.deleteObject(asset.storageKey),
      this.storage.deleteObject(thumbnailKeyFor(asset.storageKey)),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
        this.logger.warn(`Sobra no armazenamento do vídeo ${asset.id}: ${reason}`);
      }
    }
  }
}
