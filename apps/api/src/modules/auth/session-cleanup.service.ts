import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { SchedulerService } from '../../worker/scheduler.service.js';

/** Sessões encerradas ficam este tempo no banco (para diagnóstico) antes de serem apagadas. */
export const SESSION_RETENTION_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Limpeza periódica (no worker) das sessões que não valem mais há SESSION_RETENTION_DAYS: vencidas pelo limite
 * absoluto ou revogadas (logout, senha trocada, usuário bloqueado). Sem isso a tabela cresce para sempre.
 */
@Injectable()
export class SessionCleanupService implements OnModuleInit {
  private readonly logger = new Logger(SessionCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit(): void {
    this.scheduler.registerJob({
      name: 'sessions.cleanup',
      intervalSeconds: 6 * 60 * 60,
      run: async () => {
        const removed = await this.removeStale();
        if (removed > 0) this.logger.log(`Sessões antigas apagadas: ${removed}`);
      },
    });
  }

  /** Apaga as sessões vencidas ou revogadas há mais de SESSION_RETENTION_DAYS. Devolve quantas apagou. */
  async removeStale(now: Date = new Date()): Promise<number> {
    const limit = new Date(now.getTime() - SESSION_RETENTION_DAYS * DAY_MS);
    const result = await this.prisma.session.deleteMany({
      where: { OR: [{ expiresAt: { lt: limit } }, { revokedAt: { lt: limit } }] },
    });
    return result.count;
  }
}
