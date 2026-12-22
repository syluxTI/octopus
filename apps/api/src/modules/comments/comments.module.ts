import { Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { ConnectionsModule } from '../connections/connections.module.js';
import { TextsModule } from '../texts/texts.module.js';
import { CommentReplyWorkerService } from './comment-reply-worker.service.js';
import { CommentSuggestionService } from './comment-suggestion.service.js';
import { CommentsCollectorService } from './comments-collector.service.js';
import { CommentsController } from './comments.controller.js';
import { CommentsDispatcherService } from './comments-dispatcher.service.js';
import { CommentsNotifierService } from './comments-notifier.service.js';
import { CommentsService } from './comments.service.js';
import { CommentsTuning } from './comments.tuning.js';

/**
 * COMENTÁRIOS (Onda 6; decisão P3: "sugerir e aprovar" — nada é respondido automaticamente).
 * Contrato: packages/shared/src/contracts/comments.ts. Dono: agente `api-comentarios`.
 *
 *   CommentsController / CommentsService  rotas de /comments (lista, resumo, coleta imediata, sugerir, aprovar,
 *                                         ignorar, restaurar, preferências)
 *   CommentsDispatcherService   job `comments.dispatch`: entregas vencidas → `comentarios.coletar`; respostas
 *                               paradas em SENDING → `comentarios.responder`
 *   CommentsCollectorService    consumidor de `comentarios.coletar`: lê e grava os comentários novos, aplica a
 *                               lista de bloqueio e pede a sugestão automática
 *   CommentReplyWorkerService   consumidor de `comentarios.responder`: publica a resposta aprovada, uma vez só
 *   CommentSuggestionService    sugestão pela IA (cliente e chave de modules/texts e modules/integrations)
 *   CommentsTuning              tempos e tetos (ajustável nos testes, inclusive o relógio)
 *
 * Adaptadores por `CommentAdapters` (global, providers/comments); credenciais por `ProfileCredentialsService`.
 * O lado do worker só age com COMMENTS_ENABLED e no papel de worker.
 */
@Module({
  imports: [WorkerModule, ConnectionsModule, TextsModule],
  controllers: [CommentsController],
  providers: [
    CommentsTuning,
    CommentsNotifierService,
    CommentSuggestionService,
    CommentsDispatcherService,
    CommentsCollectorService,
    CommentReplyWorkerService,
    CommentsService,
  ],
  exports: [CommentsTuning, CommentsDispatcherService, CommentsCollectorService, CommentReplyWorkerService],
})
export class CommentsModule {}
