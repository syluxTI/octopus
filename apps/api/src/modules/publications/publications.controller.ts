import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import {
  type CreatePublicationsResponse,
  type PublicationBatchResponse,
  type PublicationDetail,
  type PublicationListResponse,
  ROLE_GROUPS,
} from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext, AuthWorkspace } from '../../common/auth/auth.types.js';
import { ActiveWorkspace, Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import {
  BatchParamsDto,
  CreatePublicationsRequestDto,
  CreatePublicationsResponseDto,
  PublicationBatchResponseDto,
  PublicationDetailDto,
  PublicationListQueryDto,
  PublicationListResponseDto,
  TargetParamsDto,
  UpdatePublicationRequestDto,
} from './dto.js';
import { PublicationActionsService } from './publication-actions.service.js';
import { PublicationCreateService } from './publication-create.service.js';
import { PublicationsQueryService } from './publications-query.service.js';

/**
 * Publicações — abas Publicar e Biblioteca, os dois perfis de acesso, sempre na área de trabalho ativa.
 * Contrato: packages/shared/src/contracts/publications.ts.
 */
@ApiTags('publications')
@Controller('publications')
@Roles(...ROLE_GROUPS.ALL)
export class PublicationsController {
  constructor(
    private readonly creator: PublicationCreateService,
    private readonly reader: PublicationsQueryService,
    private readonly actions: PublicationActionsService,
  ) {}

  /** RF-12/RF-13. O corpo é validado no serviço (NO_TARGETS e TEXT_TOO_LONG em vez de um erro genérico). */
  @Post()
  @ApiBody({ type: CreatePublicationsRequestDto })
  @ZodResponse({
    status: 201,
    type: CreatePublicationsResponseDto,
    description: 'Uma publicação por vídeo, com uma entrega por perfil e destino',
  })
  create(
    @Body() body: unknown,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<CreatePublicationsResponse> {
    return this.creator.create(body, auth, request);
  }

  @Get()
  @ZodResponse({ status: 200, type: PublicationListResponseDto, description: 'Mais recentes primeiro' })
  list(
    @Query() query: PublicationListQueryDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<PublicationListResponse> {
    return this.reader.list(query, workspace.id);
  }

  // Rota estática: precisa vir ANTES de `:id`.
  @Get('batches/:batchId')
  @ZodResponse({ status: 200, type: PublicationBatchResponseDto, description: 'Publicações criadas juntas' })
  batch(
    @Param() params: BatchParamsDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<PublicationBatchResponse> {
    return this.reader.batch(params.batchId, workspace.id);
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: PublicationDetailDto, description: 'Publicação com textos e entregas' })
  get(@Param() params: IdParamDto, @ActiveWorkspace() workspace: AuthWorkspace): Promise<PublicationDetail> {
    return this.reader.get(params.id, workspace.id);
  }

  /** Só agendada que ainda não começou: horário e textos. Corpo validado no serviço, como na criação. */
  @Patch(':id')
  @ApiBody({ type: UpdatePublicationRequestDto })
  @ZodResponse({ status: 200, type: PublicationDetailDto, description: 'Publicação agendada alterada' })
  update(
    @Param() params: IdParamDto,
    @Body() body: unknown,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<PublicationDetail> {
    return this.actions.update(params.id, body, auth, request);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ZodResponse({
    status: 200,
    type: PublicationDetailDto,
    description: 'Entregas que ainda não saíram, canceladas',
  })
  cancel(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<PublicationDetail> {
    return this.actions.cancel(params.id, auth, request);
  }

  /** RF-15: só as entregas com erro. */
  @Post(':id/retry-failed')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: PublicationDetailDto, description: 'Entregas com erro de volta à fila' })
  retryFailed(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<PublicationDetail> {
    return this.actions.retry(params.id, null, auth, request);
  }

  @Post(':id/targets/:targetId/retry')
  @HttpCode(200)
  @ZodResponse({
    status: 200,
    type: PublicationDetailDto,
    description: 'Uma entrega com erro de volta à fila',
  })
  retryTarget(
    @Param() params: TargetParamsDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<PublicationDetail> {
    return this.actions.retry(params.id, params.targetId, auth, request);
  }
}
