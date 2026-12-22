import { Global, Module } from '@nestjs/common';
import { CommentAdaptersRegistry } from './comment-adapters.registry.js';
import { CommentAdapters } from './comment.types.js';

/**
 * Adaptadores de comentários das redes (interface em ./comment.types.ts). Global: qualquer módulo injeta
 * `CommentAdapters`. Dono: agente `api-comentarios` (Onda 6).
 *
 *   comment-adapters.registry.ts  escolhe entre as redes reais e a simulação (`PROVIDERS_SIMULATION`)
 *   comment-scopes.ts             permissões que a conexão precisa ter concedido
 *   <rede>.comments.ts            um adaptador por rede; a simulação fica em ../simulation/simulation.comments.ts
 *
 * Nos testes, troque o registro por um falso:
 *   createTestApp(env, { configure: (builder) => builder.overrideProvider(CommentAdapters).useValue(fake) })
 */
@Global()
@Module({
  providers: [{ provide: CommentAdapters, useClass: CommentAdaptersRegistry }],
  exports: [CommentAdapters],
})
export class CommentProvidersModule {}
