import { Global, Module } from '@nestjs/common';
import { MetricsAdapters } from '../provider.types.js';
import { MetricsAdaptersRegistry } from './metrics-adapters.registry.js';

/**
 * Adaptadores de métricas das redes (interface em ../provider.types.ts). Global: qualquer módulo injeta
 * `MetricsAdapters`. Dono: agente `api-metricas` (Onda 4).
 *
 *   metrics-adapters.registry.ts  escolhe entre as redes reais e a simulação (`PROVIDERS_SIMULATION`)
 *   metrics-catalog.ts            o que cada destino fornece (fonte do `unavailable` do Dashboard)
 *   <rede>.metrics.ts             um adaptador por rede; a simulação fica em ../simulation/simulation.metrics.ts
 *
 * Nos testes de outros módulos, troque o registro por um falso:
 *   createTestApp(env, { configure: (builder) => builder.overrideProvider(MetricsAdapters).useValue(fake) })
 */
@Global()
@Module({
  providers: [{ provide: MetricsAdapters, useClass: MetricsAdaptersRegistry }],
  exports: [MetricsAdapters],
})
export class MetricsProvidersModule {}
