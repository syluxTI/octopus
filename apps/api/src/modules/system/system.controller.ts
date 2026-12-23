import { Controller, Get, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  APP_TIMEZONE,
  type AppConfigResponse,
  appConfigResponseSchema,
  type HealthResponse,
  healthResponseSchema,
  type LegalInfoResponse,
  legalInfoResponseSchema,
  type ReadinessResponse,
  readinessResponseSchema,
  ROLE_GROUPS,
} from '@octopus/shared';
import type { Request, Response } from 'express';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Public, RawResponse, Roles } from '../../common/decorators/index.js';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import { HealthService } from './health.service.js';
import { StorageUsageService } from './storage-usage.service.js';
import { StreamService } from './stream.service.js';

class HealthResponseDto extends createZodDto(healthResponseSchema) {}
class ReadinessResponseDto extends createZodDto(readinessResponseSchema) {}
class AppConfigResponseDto extends createZodDto(appConfigResponseSchema) {}
class LegalInfoResponseDto extends createZodDto(legalInfoResponseSchema) {}

/** Contrato: packages/shared/src/contracts/system.ts. */
@ApiTags('system')
@Controller()
export class SystemController {
  constructor(
    private readonly config: AppConfig,
    private readonly integrations: IntegrationSettings,
    private readonly healthService: HealthService,
    private readonly streams: StreamService,
    private readonly storageUsage: StorageUsageService,
  ) {}

  /** O processo está de pé (não consulta dependências). */
  @Get('health')
  @Public()
  @SkipThrottle({ default: true, 'ip-ceiling': true })
  @ZodResponse({ status: 200, type: HealthResponseDto, description: 'Processo no ar' })
  health(): HealthResponse {
    return this.healthService.liveness();
  }

  /** 200 se banco, Redis e RabbitMQ respondem; 503 com o detalhe por dependência se algum não responde. */
  @Get('health/ready')
  @Public()
  @SkipThrottle({ default: true, 'ip-ceiling': true })
  @ZodResponse({
    status: 200,
    type: ReadinessResponseDto,
    description: 'Dependências no ar (503 se alguma cair)',
  })
  async ready(@Res({ passthrough: true }) response: Response): Promise<ReadinessResponse> {
    const readiness = await this.healthService.readiness();
    if (readiness.status !== 'ok') response.status(503);
    return readiness;
  }

  /**
   * O que a interface precisa saber do servidor. As redes configuradas e a IA vêm de `IntegrationSettings`
   * (painel → ambiente): o que o Admin grava em Configurações → Integrações aparece aqui sem reiniciar.
   */
  @Get('config')
  @Roles(...ROLE_GROUPS.ALL)
  @ZodResponse({ status: 200, type: AppConfigResponseDto, description: 'Configuração pública do servidor' })
  async appConfig(): Promise<AppConfigResponse> {
    const { env } = this.config;
    return {
      appName: env.APP_NAME,
      timezone: APP_TIMEZONE,
      networksConfigured: this.integrations.networksConfigured,
      simulation: env.PROVIDERS_SIMULATION,
      aiEnabled: this.integrations.ai.apiKey !== null,
      mediaMaxBytes: env.MEDIA_MAX_BYTES,
      // O teto é do sistema inteiro, então o uso também (não é da área de trabalho ativa).
      storage: await this.storageUsage.usage(),
    };
  }

  /**
   * Dados das páginas públicas de Privacidade, Termos e Exclusão de dados (exigidas pelas plataformas para
   * aprovar os aplicativos). Sem sessão; vale o limite de requisições de anônimo, por IP. Só devolve o que já é
   * público por natureza (nome do sistema, quem opera, contato e endereço).
   */
  @Get('public/legal')
  @Public()
  @ZodResponse({ status: 200, type: LegalInfoResponseDto, description: 'Dados das páginas legais públicas' })
  legal(): LegalInfoResponse {
    const { env } = this.config;
    return {
      appName: env.APP_NAME,
      companyName: env.LEGAL_COMPANY_NAME,
      contactEmail: env.LEGAL_CONTACT_EMAIL ?? null,
      appUrl: env.APP_URL,
    };
  }

  /**
   * Tempo real (SSE, RF-14): eventos `event: <type>` / `data: <JSON>` só da área de trabalho efetiva da
   * requisição; comentário de ping a cada 25 s; sem reenvio de eventos perdidos.
   */
  @Get('stream')
  @Roles(...ROLE_GROUPS.ALL)
  @RawResponse()
  @SkipThrottle({ default: true, 'ip-ceiling': true })
  stream(@Auth() auth: AuthContext, @Req() request: Request, @Res() response: Response): void {
    this.streams.open(request, response, auth);
  }
}
