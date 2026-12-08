import { Module } from '@nestjs/common';
import { PublicationStateService } from './publication-state.service.js';

/**
 * Situação geral das publicações (ver publication-state.ts). Pertence à coordenação.
 * Importado pelo módulo das rotas (`PublicationsModule`) e pelo do worker (`PublishingModule`).
 */
@Module({
  providers: [PublicationStateService],
  exports: [PublicationStateService],
})
export class PublicationStateModule {}
