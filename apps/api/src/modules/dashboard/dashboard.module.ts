import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

/**
 * DASHBOARD (RF-01 a RF-06): GET /dashboard/summary, /dashboard/timeseries e /dashboard/top-videos
 * (packages/shared/src/contracts/dashboard.ts). Dono: agente `api-metricas` (Onda 4).
 *
 *   DashboardService      consultas agregadas no banco, com cache por área + filtros
 *   dashboard-cache.ts    chaves e derrubada do cache (a coleta de métricas chama `invalidateDashboardCache`)
 *   dashboard.utils.ts    período padrão, período anterior e janela do micrográfico
 *
 * Só lê: quem grava os números é o `MetricsModule` (a fronteira é o banco). O que cada rede não fornece
 * (`unavailable`) vem de `providers/metrics/metrics-catalog.ts`.
 */
@Module({
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
