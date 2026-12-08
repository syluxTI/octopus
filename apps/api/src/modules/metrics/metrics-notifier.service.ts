import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { invalidateDashboardCache } from '../dashboard/dashboard-cache.js';
import { MetricsTuning } from './metrics.tuning.js';

/**
 * AVISO DE MÉTRICAS NOVAS — junta as coletas de uma área em uma rajada só.
 *
 * A primeira coleta gravada de uma área abre uma janela de `notifyWindowSeconds`; as coletas seguintes da mesma
 * área, dentro da janela, não fazem nada. Quando a janela fecha: derruba o cache do Dashboard daquela área e
 * publica UM `metrics.updated`. Nessa ordem — a tela recarrega ao receber o aviso e não pode encontrar o cache
 * antigo. Coletas depois do fechamento abrem outra janela.
 *
 * É melhor esforço, como o cache e o tempo real: uma falha aqui nunca desfaz a coleta (o cache vence sozinho em
 * DASHBOARD_CACHE_SECONDS). No encerramento, as janelas abertas são fechadas na hora.
 */
@Injectable()
export class MetricsNotifierService implements OnModuleDestroy {
  private readonly logger = new Logger(MetricsNotifierService.name);
  private readonly windows = new Map<string, NodeJS.Timeout>();
  private readonly flushing = new Set<Promise<void>>();

  constructor(
    private readonly cache: CacheService,
    private readonly bus: RealtimeBus,
    private readonly tuning: MetricsTuning,
  ) {}

  /** Há métricas novas gravadas para a área. Não espera nem lança. */
  notify(workspaceId: string): void {
    if (this.windows.has(workspaceId)) return;
    const timer = setTimeout(
      () => {
        this.windows.delete(workspaceId);
        this.track(this.flush(workspaceId));
      },
      Math.max(0, this.tuning.notifyWindowSeconds * 1000),
    );
    timer.unref();
    this.windows.set(workspaceId, timer);
  }

  /** Fecha agora todas as janelas abertas e espera os avisos saírem (encerramento e testes). */
  async flushAll(): Promise<void> {
    const pending = [...this.windows.keys()];
    for (const timer of this.windows.values()) clearTimeout(timer);
    this.windows.clear();
    for (const workspaceId of pending) this.track(this.flush(workspaceId));
    await Promise.allSettled([...this.flushing]);
  }

  async onModuleDestroy(): Promise<void> {
    await this.flushAll();
  }

  private track(task: Promise<void>): void {
    this.flushing.add(task);
    void task.finally(() => this.flushing.delete(task));
  }

  private async flush(workspaceId: string): Promise<void> {
    try {
      await invalidateDashboardCache(this.cache, workspaceId);
      await this.bus.publish({ type: 'metrics.updated', workspaceId, at: new Date().toISOString() });
    } catch (error) {
      this.logger.warn(
        `Aviso de métricas da área ${workspaceId} não saiu: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
