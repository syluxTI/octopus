import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

/** Por quanto tempo o `GET /config` reaproveita a última soma (a limpeza por espaço sempre soma de novo). */
export const STORAGE_USAGE_CACHE_MS = 30_000;

export interface StorageUsage {
  /** Bytes ocupados pelos vídeos que ainda têm arquivo, no sistema inteiro. */
  usedBytes: number;
  /** Teto configurado (STORAGE_QUOTA_BYTES) ou null quando não há teto. */
  quotaBytes: number | null;
}

/**
 * Espaço ocupado pelos vídeos (decisão P6). O teto é do SISTEMA, então a soma é de todas as áreas de trabalho:
 * `sizeBytes` dos vídeos cujo arquivo existe (ou está chegando) no armazenamento — não lista o bucket.
 * Miniaturas (poucos KiB cada) não entram.
 */
@Injectable()
export class StorageUsageService {
  private cached: { at: number; usedBytes: number } | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  get quotaBytes(): number | null {
    const quota = this.config.env.STORAGE_QUOTA_BYTES;
    return quota > 0 ? quota : null;
  }

  /** Soma atual. `fresh: true` ignora o cache curto (usado por quem decide remover arquivos). */
  async usedBytes(options: { fresh?: boolean } = {}): Promise<number> {
    const now = Date.now();
    if (!options.fresh && this.cached && now - this.cached.at < STORAGE_USAGE_CACHE_MS) {
      return this.cached.usedBytes;
    }
    // Vídeo recusado tem o arquivo apagado na hora; o que falhou não chegou a ter arquivo montado.
    const result = await this.prisma.mediaAsset.aggregate({
      where: { purgedAt: null, status: { in: ['UPLOADING', 'PROCESSING', 'READY'] } },
      _sum: { sizeBytes: true },
    });
    const usedBytes = Number(result._sum.sizeBytes ?? 0n);
    this.cached = { at: now, usedBytes };
    return usedBytes;
  }

  async usage(options: { fresh?: boolean } = {}): Promise<StorageUsage> {
    return { usedBytes: await this.usedBytes(options), quotaBytes: this.quotaBytes };
  }

  /** Esquece a soma guardada (depois de remover arquivos). */
  invalidate(): void {
    this.cached = undefined;
  }
}
