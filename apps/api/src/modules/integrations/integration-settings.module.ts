import { Global, Module } from '@nestjs/common';
import { IntegrationSettings } from './integration-settings.js';
import { DbIntegrationSettings } from './integration-settings.service.js';

/**
 * Chaves das integrações em uso (painel → ambiente). Global: os registros das redes, o cliente de IA e o
 * `GET /config` injetam `IntegrationSettings` sem importar nada. Dono: agente `api-integracoes`.
 *
 * Depende só da infraestrutura (banco, cofre de tokens, Redis). As rotas do Admin ficam em `IntegrationsModule`.
 *
 * Nos testes, troque por um falso (`.overrideProvider(IntegrationSettings).useValue(...)`) ou, em módulos de teste
 * sem banco, importe `InMemoryIntegrationSettingsModule` (testing/in-memory-integration-settings.ts).
 */
@Global()
@Module({
  providers: [{ provide: IntegrationSettings, useClass: DbIntegrationSettings }],
  exports: [IntegrationSettings],
})
export class IntegrationSettingsModule {}
