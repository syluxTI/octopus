import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module.js';
import { TextsModule } from '../texts/texts.module.js';
import { PublicationActionsService } from './publication-actions.service.js';
import { PublicationCreateService } from './publication-create.service.js';
import { PublicationStateModule } from './publication-state.module.js';
import { PublicationsController } from './publications.controller.js';
import { PublicationsQueryService } from './publications-query.service.js';

/**
 * Publicações — rotas das abas Publicar e Biblioteca (RF-08, RF-11 a RF-15, RF-22 a RF-25, RN-03): criar, listar,
 * detalhar, alterar agendada, cancelar, reenviar falhas.
 * Contrato: packages/shared/src/contracts/publications.ts. Dono: agente `api-publicacao` (Onda 3).
 *
 *   PublicationCreateService   POST /publications (validações e criação do lote em uma transação)
 *   PublicationsQueryService   listar, detalhar e acompanhar um lote
 *   PublicationActionsService  alterar agendada, cancelar e reenviar falhas
 *
 * As transições das entregas seguem publication-state.ts e a situação geral é recalculada por
 * `PublicationStateService` (ambos da coordenação). O envio às redes (agendador e consumidores) fica em
 * `PublishingModule`, de outro dono: a fronteira é o banco.
 */
@Module({
  imports: [PublicationStateModule, ConnectionsModule, TextsModule],
  controllers: [PublicationsController],
  providers: [PublicationsQueryService, PublicationCreateService, PublicationActionsService],
  exports: [PublicationsQueryService],
})
export class PublicationsModule {}
