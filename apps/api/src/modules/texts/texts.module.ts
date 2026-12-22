import { Module } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import { AiClient, AnthropicAiClient } from './ai-client.js';
import { TextVariationService } from './text-variation.service.js';
import { TextsController } from './texts.controller.js';
import { TextsService } from './texts.service.js';

/**
 * Texto por destino com IA (RF-09, RF-10): POST /texts/adapt.
 * Contrato: packages/shared/src/contracts/publications.ts. Dono: agente `api-textos` (Onda 3).
 *
 * `AiClient` é a porta para o Claude: a fábrica cria o cliente real, que lê a chave de `IntegrationSettings`
 * (painel → ambiente) a cada chamada; os testes a trocam com `overrideProvider(AiClient)`. É exportada porque o
 * teste da chave (`POST /integrations/ai/test`, em modules/integrations) usa a mesma porta.
 *
 * `TextVariationService` (variação por perfil, decisão P2) é usado por modules/publications ao criar e alterar.
 */
@Module({
  controllers: [TextsController],
  providers: [
    TextsService,
    TextVariationService,
    {
      provide: AiClient,
      useFactory: (settings: IntegrationSettings, config: AppConfig) =>
        new AnthropicAiClient(settings, config),
      inject: [IntegrationSettings, AppConfig],
    },
  ],
  exports: [AiClient, TextVariationService],
})
export class TextsModule {}
