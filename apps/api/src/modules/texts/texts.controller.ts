import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type AdaptTextResponse, ROLE_GROUPS } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { AdaptTextRequestDto, AdaptTextResponseDto } from './dto.js';
import { TextsService } from './texts.service.js';

/** Texto por destino com IA (RF-09, RF-10) — contrato em packages/shared/src/contracts/publications.ts. */
@ApiTags('texts')
@Controller('texts')
@Roles(...ROLE_GROUPS.ALL)
export class TextsController {
  constructor(private readonly service: TextsService) {}

  @Post('adapt')
  @HttpCode(200)
  @ZodResponse({
    status: 200,
    type: AdaptTextResponseDto,
    description: 'Prévia do texto de cada destino pedido, na ordem pedida (pela IA ou cópia do texto-base)',
  })
  adapt(
    @Body() body: AdaptTextRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<AdaptTextResponse> {
    return this.service.adapt(auth, body, request);
  }
}
