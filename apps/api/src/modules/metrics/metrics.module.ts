import { Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { ConnectionsModule } from '../connections/connections.module.js';
import { PublicationStateModule } from '../publications/publication-state.module.js';
import { MetricsCollectorService } from './metrics-collector.service.js';
import { MetricsDispatcherService } from './metrics-dispatcher.service.js';
import { MetricsNotifierService } from './metrics-notifier.service.js';
import { MetricsTuning } from './metrics.tuning.js';

/**
 * COLETA DE MÉTRICAS (RF-03, RF-05, RF-06). Não tem rotas HTTP; só age no papel de worker e com METRICS_ENABLED.
 * Dono: agente `api-metricas` (Onda 4).
 *
 *   MetricsDispatcherService  job `metrics.dispatch`: entregas publicadas com `nextMetricsAt` vencido e perfis
 *                             sem medição recente no dia → mensagens em `metricas.coletar`
 *   MetricsCollectorService   consumidor de `metricas.coletar`: busca os números na rede e grava
 *                             `TargetMetricDaily` / `ProfileMetricDaily`; para entrega DRAFT_SENT (rascunho do
 *                             TikTok), confere se virou post e, se virou, passa a entrega a PUBLISHED
 *   MetricsNotifierService    junta as coletas de uma área em um `metrics.updated` e derruba o cache do Dashboard
 *   MetricsTuning             cadência, esperas e tamanhos de lote (ajustável nos testes, inclusive o relógio)
 *
 * Adaptadores por `MetricsAdapters` (global); credenciais por `ProfileCredentialsService` (ConnectionsModule).
 * A fronteira com o Dashboard é o banco e o prefixo de cache (`../dashboard/dashboard-cache.ts`).
 */
@Module({
  imports: [WorkerModule, ConnectionsModule, PublicationStateModule],
  providers: [MetricsTuning, MetricsNotifierService, MetricsDispatcherService, MetricsCollectorService],
  exports: [MetricsTuning, MetricsNotifierService, MetricsDispatcherService, MetricsCollectorService],
})
export class MetricsModule {}
