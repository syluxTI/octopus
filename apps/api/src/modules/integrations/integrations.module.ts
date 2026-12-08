import { Module } from '@nestjs/common';
import { TextsModule } from '../texts/texts.module.js';
import { IntegrationSettingsModule } from './integration-settings.module.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsService } from './integrations.service.js';

/**
 * Integrações pelo painel: o Admin grava as chaves dos aplicativos das redes e da IA em Configurações →
 * Integrações, sem mexer no servidor nem reiniciar. Contrato: packages/shared/src/contracts/integrations.ts.
 * Dono: agente `api-integracoes`.
 *
 *   IntegrationSettingsModule (global)  as chaves EM USO (painel → ambiente), em memória, para os registros das
 *                                       redes, o cliente de IA e o GET /config
 *   IntegrationsController/Service      as rotas /integrations… (só ADMIN) e o teste da chave da IA
 *
 * Importa o `TextsModule` pela porta `AiClient`: o teste da chave usa o mesmo cliente da adaptação de texto.
 */
@Module({
  imports: [IntegrationSettingsModule, TextsModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService],
})
export class IntegrationsModule {}
