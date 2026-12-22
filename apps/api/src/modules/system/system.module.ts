import { Module } from '@nestjs/common';
import { IntegrationSettingsModule } from '../integrations/integration-settings.module.js';
import { HealthService } from './health.service.js';
import { StorageUsageService } from './storage-usage.service.js';
import { StreamService } from './stream.service.js';
import { SystemController } from './system.controller.js';

/**
 * Saúde (/health, /health/ready), configuração pública (/config), dados legais públicos (/public/legal) e tempo
 * real (/stream).
 * Contrato: packages/shared/src/contracts/system.ts. Dono: agente `infra-fila` (Onda 1).
 *
 * Exporta `HealthService` (o worker serve a mesma saúde sem o HTTP do Nest) e `StreamService`
 * (`closeSession`/`closeUser` para encerrar fluxos quando uma sessão é revogada) e `StorageUsageService` (espaço
 * ocupado pelos vídeos: o `GET /config` mostra e a limpeza por espaço da mídia decide com ele).
 *
 * Importa `IntegrationSettingsModule` (que é global) de forma explícita porque o `GET /config` lê dele as redes
 * configuradas e a IA: assim o módulo continua completo quando montado fora do AppModule (testes da infra).
 */
@Module({
  imports: [IntegrationSettingsModule],
  controllers: [SystemController],
  providers: [HealthService, StreamService, StorageUsageService],
  exports: [HealthService, StreamService, StorageUsageService],
})
export class SystemModule {}
