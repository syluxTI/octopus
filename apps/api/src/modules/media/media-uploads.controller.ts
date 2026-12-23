import { Body, Controller, Delete, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { type MediaAsset, ROLE_GROUPS, type UploadPartResponse, type UploadSession } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import {
  CreateUploadRequestDto,
  MediaAssetDto,
  UploadPartParamsDto,
  UploadPartResponseDto,
  UploadSessionDto,
} from './dto.js';
import { MediaUploadService } from './media-upload.service.js';

const PART_CONTENT_TYPE = 'application/octet-stream';

/** Envio dos vídeos em partes (RF-07) — contrato em packages/shared/src/contracts/media.ts. */
@ApiTags('media')
@Controller('media/uploads')
@Roles(...ROLE_GROUPS.ALL)
export class MediaUploadsController {
  constructor(private readonly uploads: MediaUploadService) {}

  @Post()
  @ZodResponse({ status: 201, type: UploadSessionDto, description: 'Envio aberto; plano das partes' })
  create(@Body() body: CreateUploadRequestDto, @Auth() auth: AuthContext): Promise<UploadSession> {
    return this.uploads.create(auth, body);
  }

  /** O corpo é o pedaço do arquivo, cru: nenhum leitor de corpo o carrega; ele segue em fluxo até o armazenamento. */
  @Put(':id/parts/:partNumber')
  @ApiConsumes(PART_CONTENT_TYPE)
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ZodResponse({ status: 200, type: UploadPartResponseDto, description: 'Parte recebida' })
  writePart(
    @Param() params: UploadPartParamsDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<UploadPartResponse> {
    if (!request.is(PART_CONTENT_TYPE)) {
      throw new AppException('FILE_TYPE_NOT_ALLOWED', 415, `Envie a parte como ${PART_CONTENT_TYPE}.`);
    }
    return this.uploads.writePart(auth, params.id, params.partNumber, request);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: MediaAssetDto, description: 'Vídeo montado, conferido e aprovado' })
  complete(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<MediaAsset> {
    return this.uploads.complete(auth, params.id, request);
  }

  @Delete(':id')
  @HttpCode(204)
  async cancel(@Param() params: IdParamDto, @Auth() auth: AuthContext): Promise<void> {
    await this.uploads.cancel(auth, params.id);
  }
}
