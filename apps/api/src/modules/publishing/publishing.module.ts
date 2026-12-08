import { Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { ConnectionsModule } from '../connections/connections.module.js';
import { MediaModule } from '../media/media.module.js';
import { PublicationStateModule } from '../publications/publication-state.module.js';
import { PublishDispatcherService } from './publish-dispatcher.service.js';
import { PublishLimitsService } from './publish-limits.service.js';
import { PublishWorkerService } from './publish-worker.service.js';
import { PublishingTuning } from './publishing.tuning.js';

/**
 * Envio às redes (RF-13 a RF-15, RNF-03, RNF-04): o agendador que coloca na fila as entregas vencidas e os
 * consumidores das filas `publicar.*`, que conferem limites, chamam o adaptador da rede e gravam o resultado.
 * Não tem rotas HTTP. Dono: agente `worker-publicacao` (Onda 3).
 *
 *   PublishDispatcherService  job `publishing.dispatch`: entregas vencidas → QUEUED + mensagem na fila da rede
 *   PublishWorkerService      consumidores de `publicar.*`: assume, confere, chama o adaptador, grava o resultado
 *   PublishLimitsService      limite diário do perfil e teto diário do projeto no YouTube (RNF-04)
 *   PublishingTuning          esperas, tetos e tamanho dos lotes (ajustável nos testes)
 *
 * Transições conforme ../publications/publication-state.ts; vídeo por `MediaAccess`; credenciais por
 * `ProfileCredentialsService` (ConnectionsModule); adaptadores por `PublishAdapters` (global).
 */
@Module({
  imports: [WorkerModule, PublicationStateModule, MediaModule, ConnectionsModule],
  providers: [PublishingTuning, PublishLimitsService, PublishDispatcherService, PublishWorkerService],
  exports: [PublishingTuning, PublishDispatcherService, PublishWorkerService],
})
export class PublishingModule {}
