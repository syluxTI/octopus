import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type AiIntegration,
  type AiTestResponse,
  type IntegrationsResponse,
  type NetworkIntegration,
  ROLE_GROUPS,
} from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import {
  AiIntegrationDto,
  AiTestResponseDto,
  IntegrationNetworkParamsDto,
  IntegrationsResponseDto,
  NetworkIntegrationDto,
  SaveAiIntegrationRequestDto,
  SaveNetworkIntegrationRequestDto,
} from './dto.js';
import { IntegrationsService } from './integrations.service.js';

/**
 * Integrações (Configurações → Integrações) — só ADMIN. Contrato em packages/shared/src/contracts/integrations.ts.
 * Nenhuma resposta carrega segredo: só `secretSet` / `keySet`.
 */
@ApiTags('integrations')
@Controller('integrations')
@Roles(...ROLE_GROUPS.ADMIN_ONLY)
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  @ZodResponse({ status: 200, type: IntegrationsResponseDto, description: 'Chaves das redes e da IA em uso' })
  overview(): Promise<IntegrationsResponse> {
    return this.integrations.overview();
  }

  @Put('networks/:network')
  @ZodResponse({ status: 200, type: NetworkIntegrationDto, description: 'Aplicativo da rede gravado' })
  saveNetwork(
    @Param() params: IntegrationNetworkParamsDto,
    @Body() body: SaveNetworkIntegrationRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<NetworkIntegration> {
    return this.integrations.saveNetwork(params.network, body, auth, request);
  }

  @Delete('networks/:network')
  @ZodResponse({
    status: 200,
    type: NetworkIntegrationDto,
    description: 'O que o painel gravou foi apagado; volta a valer o ambiente, se ele definir o aplicativo',
  })
  clearNetwork(
    @Param() params: IntegrationNetworkParamsDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<NetworkIntegration> {
    return this.integrations.clearNetwork(params.network, auth, request);
  }

  @Put('ai')
  @ZodResponse({ status: 200, type: AiIntegrationDto, description: 'Chave e/ou modelo da IA gravados' })
  saveAi(
    @Body() body: SaveAiIntegrationRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<AiIntegration> {
    return this.integrations.saveAi(body, auth, request);
  }

  @Delete('ai')
  @ZodResponse({
    status: 200,
    type: AiIntegrationDto,
    description: 'O que o painel gravou foi apagado; voltam a valer a chave e o modelo do ambiente',
  })
  clearAi(@Auth() auth: AuthContext, @Req() request: Request): Promise<AiIntegration> {
    return this.integrations.clearAi(auth, request);
  }

  @Post('ai/test')
  @HttpCode(200)
  @ZodResponse({
    status: 200,
    type: AiTestResponseDto,
    description: 'Resultado do teste da chave e do modelo em uso',
  })
  testAi(@Auth() auth: AuthContext, @Req() request: Request): Promise<AiTestResponse> {
    return this.integrations.testAi(auth, request);
  }
}
