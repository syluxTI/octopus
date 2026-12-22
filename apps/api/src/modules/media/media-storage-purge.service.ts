import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { StorageService } from '../../infra/storage/storage.service.js';
import { SchedulerService } from '../../worker/scheduler.service.js';
import { AuditService } from '../audit/audit.service.js';
import { StorageUsageService } from '../system/storage-usage.service.js';

const DAY_MS = 86_400_000;
const PAGE_SIZE = 100;

/** Situações em que a publicação já terminou (não vai mais ler o arquivo sozinha). */
const FINAL_PUBLICATION_STATUSES = ['PUBLISHED', 'PARTIAL', 'FAILED', 'CANCELED'] as const;
/** Entregas que ainda vão (ou podem estar) lendo o arquivo. */
const PENDING_TARGET_STATUSES = ['SCHEDULED', 'QUEUED', 'PUBLISHING', 'WAITING_LIMIT'] as const;

/** Por que o vídeo entrou na limpeza: já publicado (`published`) ou enviado e nunca usado (`unused`). */
export type PurgeKind = 'published' | 'unused';

export interface PurgeResult {
  /** false = nada a fazer (sem teto configurado ou uso abaixo do gatilho). */
  triggered: boolean;
  usedBefore: number;
  usedAfter: number;
  /** Ids dos vídeos cujo arquivo foi removido, na ordem da remoção. */
  purged: string[];
}

interface Candidate {
  id: string;
  workspaceId: string;
  storageKey: string;
  sizeBytes: bigint;
}

/**
 * Limpeza por espaço (decisão P6, no worker): os vídeos ficam guardados até o armazenamento chegar perto do teto.
 * A cada STORAGE_PURGE_SCAN_MINUTES, se o espaço usado passar de STORAGE_PURGE_AT_PERCENT de STORAGE_QUOTA_BYTES,
 * remove o ARQUIVO (a linha, a miniatura, o histórico e as métricas ficam) dos vídeos mais antigos elegíveis, até
 * voltar a STORAGE_PURGE_TO_PERCENT:
 *
 *  1. vídeos com publicação em que TODAS as publicações terminaram (PUBLISHED, PARTIAL, FAILED, CANCELED) há mais
 *     de STORAGE_PURGE_MIN_AGE_DAYS e nenhuma entrega está pendente (agendada, na fila, publicando, aguardando
 *     limite);
 *  2. só depois, vídeos enviados e nunca usados, mais antigos que o mesmo prazo.
 *
 * Sem teto (STORAGE_QUOTA_BYTES=0) nada é removido. É manutenção do sistema: varre todas as áreas de trabalho.
 * Uma entrega FAILED de um vídeo removido ainda pode ser reenviada pelo usuário — quem publica recebe null de
 * `MediaAccess.forPublishing` (ou `MediaPurgedError` se já estava lendo) e encerra a entrega com o motivo.
 */
@Injectable()
export class MediaStoragePurgeService implements OnModuleInit {
  private readonly logger = new Logger(MediaStoragePurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly scheduler: SchedulerService,
    private readonly storage: StorageService,
    private readonly usage: StorageUsageService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeBus,
  ) {}

  onModuleInit(): void {
    this.scheduler.registerJob({
      name: 'media.storage.purge',
      intervalSeconds: this.config.env.STORAGE_PURGE_SCAN_MINUTES * 60,
      lockTtlSeconds: 60,
      run: async () => {
        const result = await this.run();
        if (!result.triggered) return;
        this.logger.log(
          `Limpeza por espaço: ${result.purged.length} arquivo(s) removido(s), ` +
            `${result.usedBefore} → ${result.usedAfter} bytes em uso`,
        );
        if (result.usedAfter > this.targetBytes()) {
          this.logger.warn(
            'Limpeza por espaço: o uso continua acima do alvo e não há mais vídeos elegíveis ' +
              '(os restantes têm publicação em andamento ou são recentes). Aumente STORAGE_QUOTA_BYTES ou o espaço.',
          );
        }
      },
    });
  }

  /** Uma passada da limpeza. Repetir é seguro: só age enquanto o uso está acima do gatilho. */
  async run(now: Date = new Date()): Promise<PurgeResult> {
    const quota = this.config.env.STORAGE_QUOTA_BYTES;
    const usedBefore = await this.usage.usedBytes({ fresh: true });
    const idle: PurgeResult = { triggered: false, usedBefore, usedAfter: usedBefore, purged: [] };
    if (quota <= 0) return idle;
    if (usedBefore <= (quota * this.config.env.STORAGE_PURGE_AT_PERCENT) / 100) return idle;

    const target = this.targetBytes();
    const cutoff = new Date(now.getTime() - this.config.env.STORAGE_PURGE_MIN_AGE_DAYS * DAY_MS);
    const purged: string[] = [];
    let used = usedBefore;
    for (const kind of ['published', 'unused'] as const) {
      const where = eligibleWhere(kind, cutoff);
      let cursor: { createdAt: Date; id: string } | undefined;
      while (used > target) {
        // Os mais antigos primeiro. O cursor pula os que não puderam ser removidos nesta passada.
        const page: (Candidate & { createdAt: Date })[] = await this.prisma.mediaAsset.findMany({
          where: cursor
            ? {
                AND: [
                  where,
                  {
                    OR: [
                      { createdAt: { gt: cursor.createdAt } },
                      { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                    ],
                  },
                ],
              }
            : where,
          select: { id: true, workspaceId: true, storageKey: true, sizeBytes: true, createdAt: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: PAGE_SIZE,
        });
        for (const asset of page) {
          if (used <= target) break;
          if (await this.purge(asset, kind, where, now)) {
            used -= Number(asset.sizeBytes);
            purged.push(asset.id);
          }
        }
        if (page.length < PAGE_SIZE) break;
        const last = page.at(-1) as Candidate & { createdAt: Date };
        cursor = { createdAt: last.createdAt, id: last.id };
      }
      if (used <= target) break;
    }
    this.usage.invalidate();
    return { triggered: true, usedBefore, usedAfter: used, purged };
  }

  private targetBytes(): number {
    return (this.config.env.STORAGE_QUOTA_BYTES * this.config.env.STORAGE_PURGE_TO_PERCENT) / 100;
  }

  /**
   * Remove o arquivo de UM vídeo. Marca `purgedAt` primeiro (conferindo de novo, sob trava da linha, que o vídeo
   * continua elegível) e só então apaga do armazenamento: assim nunca existe vídeo "com arquivo" no banco e sem
   * arquivo no bucket. Se o armazenamento falhar, a marca é desfeita e o vídeo fica para a próxima passada.
   */
  private async purge(
    asset: Candidate,
    kind: PurgeKind,
    where: Prisma.MediaAssetWhereInput,
    now: Date,
  ): Promise<boolean> {
    const claimed = await this.prisma.$transaction(async (tx) => {
      // Criar uma publicação com este vídeo trava a linha (chave estrangeira): as duas coisas não se cruzam.
      await tx.$queryRaw`SELECT 1 FROM "media_assets" WHERE "id" = ${asset.id}::uuid FOR UPDATE`;
      const updated = await tx.mediaAsset.updateMany({
        where: { AND: [where, { id: asset.id }] },
        data: { purgedAt: now },
      });
      return updated.count === 1;
    });
    if (!claimed) return false;

    try {
      await this.storage.deleteObject(asset.storageKey);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Limpeza por espaço: arquivo do vídeo ${asset.id} não removido: ${reason}`);
      await this.prisma.mediaAsset
        .updateMany({ where: { id: asset.id, purgedAt: now }, data: { purgedAt: null } })
        .catch(() => undefined);
      return false;
    }

    // O arquivo já saiu: auditoria e aviso às telas não podem desfazer nem interromper a passada.
    try {
      await this.audit.record({
        action: 'media.purged',
        userId: null,
        workspaceId: asset.workspaceId,
        entity: 'media',
        entityId: asset.id,
        meta: { reason: 'storage_quota', kind, sizeBytes: Number(asset.sizeBytes) },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Limpeza por espaço: auditoria do vídeo ${asset.id} não gravada: ${reason}`);
    }
    await this.realtime.publish({
      type: 'media.updated',
      workspaceId: asset.workspaceId,
      at: new Date().toISOString(),
      mediaAssetId: asset.id,
    });
    return true;
  }
}

/** Filtro dos vídeos que podem perder o arquivo. `cutoff` = agora − STORAGE_PURGE_MIN_AGE_DAYS. */
export function eligibleWhere(kind: PurgeKind, cutoff: Date): Prisma.MediaAssetWhereInput {
  const base: Prisma.MediaAssetWhereInput = { status: 'READY', purgedAt: null };
  if (kind === 'unused') return { ...base, publications: { none: {} }, createdAt: { lte: cutoff } };
  return {
    ...base,
    publications: {
      some: {},
      every: {
        status: { in: [...FINAL_PUBLICATION_STATUSES] },
        // Terminada há mais que o prazo. Publicação antiga sem `finishedAt` (cancelada antes de começar): vale
        // a última alteração.
        OR: [{ finishedAt: { lte: cutoff } }, { finishedAt: null, updatedAt: { lte: cutoff } }],
        targets: { none: { status: { in: [...PENDING_TARGET_STATUSES] } } },
      },
    },
  };
}
