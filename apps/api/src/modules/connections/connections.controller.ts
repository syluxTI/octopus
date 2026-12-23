import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type AuthorizeResponse,
  type Connection,
  type FacebookPagesResponse,
  ROLE_GROUPS,
} from '@octopus/shared';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { ConnectionsService } from './connections.service.js';
import {
  AuthorizeResponseDto,
  ConnectionDto,
  FacebookPagesResponseDto,
  SelectFacebookPagesRequestDto,
} from './dto.js';
import { OAuthFlowService } from './oauth-flow.service.js';

/** Conexões existentes — os dois perfis, na área de trabalho ativa. Contrato: contracts/connections.ts. */
@ApiTags('connections')
@Controller('connections')
@Roles(...ROLE_GROUPS.ALL)
export class ConnectionsController {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly oauth: OAuthFlowService,
  ) {}

  /** RF-20: o mesmo login oficial; a conta que voltar tem de ser a mesma. */
  @Post(':id/reconnect')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: AuthorizeResponseDto, description: 'Endereço do login oficial da rede' })
  reconnect(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthorizeResponse> {
    return this.oauth.reconnect(params.id, auth, response);
  }

  @Post(':id/check')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: ConnectionDto, description: 'Situação conferida na rede agora' })
  check(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Connection> {
    return this.connections.check(params.id, auth, request);
  }

  /** RF-21: apaga os tokens; os perfis ficam desligados, para o histórico. */
  @Delete(':id')
  @HttpCode(204)
  async disconnect(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<void> {
    await this.connections.disconnect(params.id, auth, request);
  }

  @Get(':id/facebook-pages')
  @ZodResponse({
    status: 200,
    type: FacebookPagesResponseDto,
    description: 'Fanpages que a conta administra',
  })
  listFacebookPages(@Param() params: IdParamDto, @Auth() auth: AuthContext): Promise<FacebookPagesResponse> {
    return this.connections.listFacebookPages(params.id, auth);
  }

  /** RF-17: lista COMPLETA das fanpages do bloco. Mais de 5 → TOO_MANY_PAGES, conferido no serviço. */
  @Put(':id/facebook-pages')
  @ZodResponse({ status: 200, type: ConnectionDto, description: 'Fanpages do bloco atualizadas' })
  selectFacebookPages(
    @Param() params: IdParamDto,
    @Body() body: SelectFacebookPagesRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Connection> {
    return this.connections.selectFacebookPages(params.id, body, auth, request);
  }
}
