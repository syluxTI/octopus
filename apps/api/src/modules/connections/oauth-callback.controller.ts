import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public, RawResponse } from '../../common/decorators/index.js';
import { OAuthFlowService } from './oauth-flow.service.js';

/**
 * Retorno do login oficial das redes. PÚBLICA: quem chega é o navegador vindo do site da rede, e o cookie de
 * sessão (SameSite=Strict) não acompanha essa navegação. A proteção é o `state` de uso único preso à sessão que
 * iniciou, mais o cookie próprio do fluxo (ver OAuthFlowService e contracts/connections.ts).
 *
 * Sempre responde 302 para o front — inclusive nos erros; nunca JSON nem detalhe técnico na URL.
 */
@ApiTags('connections')
@Controller('oauth')
export class OAuthCallbackController {
  constructor(private readonly oauth: OAuthFlowService) {}

  @Get(':network/callback')
  @Public()
  @RawResponse()
  @ApiExcludeEndpoint()
  async callback(
    @Param('network') network: string,
    @Query() query: Record<string, unknown>,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const location = await this.oauth.complete(network, query, request, response);
    response.redirect(302, location);
  }
}
