import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module.js';
import { MetricsModule } from '../metrics/metrics.module.js';
import { TikTokWebhookController } from './tiktok-webhook.controller.js';
import { TikTokWebhookService } from './tiktok-webhook.service.js';
import { WebhookRawBodyInstaller } from './webhook-raw-body.js';

/**
 * AVISOS DAS REDES (webhooks). Dono: agente `adaptadores`.
 *
 *   POST /api/v1/webhooks/tiktok   avisos do TikTok: identifica o post de um rascunho (decisão D15), registra
 *                                  falha do rascunho e marca a conexão quando a conta remove o acesso.
 *
 * `DraftPromotionService` vem do MetricsModule; credenciais e conexão, do ConnectionsModule; o segredo do
 * aplicativo, de `IntegrationSettings` (global).
 */
@Module({
  imports: [MetricsModule, ConnectionsModule],
  controllers: [TikTokWebhookController],
  providers: [WebhookRawBodyInstaller, TikTokWebhookService],
  exports: [TikTokWebhookService],
})
export class WebhooksModule {}
