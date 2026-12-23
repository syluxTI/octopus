import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ROLE_GROUPS } from '@octopus/shared';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, RawResponse, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { MeService } from './me.service.js';

/** Um dia: o endereço da foto leva um carimbo (?v=) que muda a cada troca, então o cache pode ser longo. */
const PHOTO_CACHE_SECONDS = 86_400;

/** Bytes da foto de perfil. Fica à parte do UsersController (só ADMIN) porque atende os dois perfis. */
@ApiTags('me')
@Controller('users')
export class UserPhotoController {
  constructor(private readonly service: MeService) {}

  @Get(':id/photo')
  @Roles(...ROLE_GROUPS.ALL)
  @RawResponse()
  async photo(
    @Param() params: IdParamDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
    @Res() res: Response,
  ): Promise<void> {
    const etag = await this.service.photoEtag(auth, params.id);
    // Cache só no navegador de quem pediu (nunca em proxy): a foto depende de quem está autenticado.
    res.setHeader('Cache-Control', `private, max-age=${PHOTO_CACHE_SECONDS}`);
    res.setHeader('ETag', etag);
    if (request.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    const photo = await this.service.photoBytes(params.id);
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Content-Length', String(photo.bytes.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.status(200).end(photo.bytes);
  }
}
