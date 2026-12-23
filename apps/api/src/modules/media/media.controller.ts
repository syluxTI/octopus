import { pipeline } from 'node:stream/promises';
import { Controller, Delete, Get, HttpCode, Param, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type MediaAsset, type MediaListResponse, ROLE_GROUPS } from '@octopus/shared';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, RawResponse, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { type ByteRange, type ObjectStream, StorageError } from '../../infra/storage/storage.types.js';
import { MediaAssetDto, MediaListQueryDto, MediaListResponseDto } from './dto.js';
import { MediaService } from './media.service.js';

/** A miniatura não muda depois de gerada e o endereço leva um carimbo (?v=): o cache pode ser longo. */
const THUMBNAIL_CACHE_SECONDS = 86_400;
/** O arquivo de um vídeo nunca muda; uma hora de cache deixa a prévia avançar e voltar sem baixar de novo. */
const CONTENT_CACHE_SECONDS = 3_600;

/** Vídeos da área de trabalho ativa (RF-07) — contrato em packages/shared/src/contracts/media.ts. */
@ApiTags('media')
@Controller('media')
@Roles(...ROLE_GROUPS.ALL)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Get()
  @ZodResponse({
    status: 200,
    type: MediaListResponseDto,
    description: 'Vídeos da área, mais recentes primeiro',
  })
  list(@Query() query: MediaListQueryDto, @Auth() auth: AuthContext): Promise<MediaListResponse> {
    return this.media.list(auth, query);
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: MediaAssetDto, description: 'Vídeo' })
  get(@Param() params: IdParamDto, @Auth() auth: AuthContext): Promise<MediaAsset> {
    return this.media.get(auth, params.id);
  }

  @Get(':id/thumbnail')
  @RawResponse()
  async thumbnail(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Res() res: Response,
  ): Promise<void> {
    const thumbnail = await this.media.openThumbnail(auth, params.id);
    // Cache só no navegador de quem pediu (nunca em proxy): o vídeo é de uma área de trabalho.
    res.setHeader('Cache-Control', `private, max-age=${THUMBNAIL_CACHE_SECONDS}, immutable`);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(thumbnail.size));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.status(200);
    await send(thumbnail, res);
  }

  /** Prévia do vídeo. Armazenamento local: o arquivo, com Range (206). S3: 302 para um endereço assinado curto. */
  @Get(':id/content')
  @RawResponse()
  async content(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
    @Res() res: Response,
  ): Promise<void> {
    const content = await this.media.openContent(auth, params.id);
    if (content.kind === 'redirect') {
      res.redirect(302, content.url); // mantém o Cache-Control: no-store padrão (o endereço vence logo)
      return;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    const unsatisfiable = (): void => {
      res.setHeader('Content-Range', `bytes */${content.size}`);
      res.status(416).end();
    };
    // -1 = intervalo fora do arquivo; -2 (malformado), vários intervalos ou outra unidade = arquivo inteiro.
    const requested = request.range(content.size, { combine: true });
    if (requested === -1) return unsatisfiable();
    const range: ByteRange | undefined =
      Array.isArray(requested) && requested.type === 'bytes' && requested.length === 1
        ? requested[0]
        : undefined;

    let file: ObjectStream;
    try {
      file = await content.open(range);
    } catch (error) {
      if (error instanceof StorageError && error.code === 'INVALID_RANGE') return unsatisfiable();
      throw error;
    }
    res.setHeader('Cache-Control', `private, max-age=${CONTENT_CACHE_SECONDS}`);
    res.setHeader('Content-Type', content.mimeType);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    if (file.contentRange) res.setHeader('Content-Range', file.contentRange);
    res.status(file.contentRange ? 206 : 200);
    await send(file, res);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<void> {
    await this.media.remove(auth, params.id, request);
  }
}

/** Envia o arquivo em fluxo. Quem assiste fecha a conexão no meio o tempo todo (avançar o vídeo): não é erro. */
async function send(file: ObjectStream, res: Response): Promise<void> {
  try {
    await pipeline(file.stream, res);
  } catch {
    file.stream.destroy();
    if (!res.destroyed) res.destroy();
  }
}
