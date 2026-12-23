import {
  aiIntegrationSchema,
  aiTestResponseSchema,
  integrationsResponseSchema,
  networkIntegrationSchema,
  networkParamSchema,
  saveAiIntegrationRequestSchema,
  saveNetworkIntegrationRequestSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** `/integrations/networks/:network` — a rede na URL, como nas rotas de conexão (minúsculas; maiúsculas também valem). */
export class IntegrationNetworkParamsDto extends createZodDto(z.object({ network: networkParamSchema })) {}

export class IntegrationsResponseDto extends createZodDto(integrationsResponseSchema) {}
export class NetworkIntegrationDto extends createZodDto(networkIntegrationSchema) {}
export class SaveNetworkIntegrationRequestDto extends createZodDto(saveNetworkIntegrationRequestSchema) {}
export class AiIntegrationDto extends createZodDto(aiIntegrationSchema) {}
export class SaveAiIntegrationRequestDto extends createZodDto(saveAiIntegrationRequestSchema) {}
export class AiTestResponseDto extends createZodDto(aiTestResponseSchema) {}
