import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type AuthorizeResponse, type Block, type BlockListResponse, ROLE_GROUPS } from '@octopus/shared';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext, AuthWorkspace } from '../../common/auth/auth.types.js';
import { ActiveWorkspace, Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { BlocksService } from './blocks.service.js';
import {
  AuthorizeResponseDto,
  BlockDto,
  BlockListResponseDto,
  BlockNetworkParamsDto,
  CreateBlockRequestDto,
  UpdateBlockRequestDto,
} from './dto.js';
import { OAuthFlowService } from './oauth-flow.service.js';

/** Blocos de conexão — os dois perfis, na área de trabalho ativa. Contrato: contracts/connections.ts. */
@ApiTags('connections')
@Controller('blocks')
@Roles(...ROLE_GROUPS.ALL)
export class BlocksController {
  constructor(
    private readonly blocks: BlocksService,
    private readonly oauth: OAuthFlowService,
  ) {}

  @Get()
  @ZodResponse({ status: 200, type: BlockListResponseDto, description: 'Blocos com suas conexões e perfis' })
  list(@ActiveWorkspace() workspace: AuthWorkspace): Promise<BlockListResponse> {
    return this.blocks.list(workspace.id);
  }

  @Post()
  @ZodResponse({ status: 201, type: BlockDto, description: 'Bloco criado' })
  create(
    @Body() body: CreateBlockRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Block> {
    return this.blocks.create(body, auth, request);
  }

  @Patch(':id')
  @ZodResponse({ status: 200, type: BlockDto, description: 'Bloco renomeado e/ou reposicionado' })
  update(
    @Param() params: IdParamDto,
    @Body() body: UpdateBlockRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Block> {
    return this.blocks.update(params.id, body, auth, request);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<void> {
    await this.blocks.remove(params.id, auth, request);
  }

  /** Início do login oficial: devolve o endereço da rede e grava o cookie próprio do fluxo. */
  @Post(':id/connections/:network/authorize')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: AuthorizeResponseDto, description: 'Endereço do login oficial da rede' })
  authorize(
    @Param() params: BlockNetworkParamsDto,
    @Auth() auth: AuthContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthorizeResponse> {
    return this.oauth.authorize(params.id, params.network, auth, response);
  }
}
