import { Global, Module } from '@nestjs/common';
import { PublishAdapters } from '../provider.types.js';
import { PublishAdaptersRegistry } from './publish-adapters.registry.js';

/**
 * Adaptadores de publicação das redes (interface em ../provider.types.ts). Global: qualquer módulo injeta
 * `PublishAdapters`. Dono: agente `adaptadores` (Onda 3).
 *
 * Nos testes de outros módulos, troque o registro por um falso:
 *   createTestApp(env, { configure: (builder) => builder.overrideProvider(PublishAdapters).useValue(fake) })
 */
@Global()
@Module({
  providers: [{ provide: PublishAdapters, useClass: PublishAdaptersRegistry }],
  exports: [PublishAdapters],
})
export class PublishProvidersModule {}
