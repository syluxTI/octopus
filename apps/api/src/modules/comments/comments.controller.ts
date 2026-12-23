import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type Comment,
  type CommentListResponse,
  type CommentSettings,
  type CommentSummary,
  type CommentSyncResponse,
  ROLE_GROUPS,
} from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { CommentsService } from './comments.service.js';
import {
  CommentDto,
  CommentListQueryDto,
  CommentListResponseDto,
  CommentSettingsDto,
  CommentSummaryDto,
  CommentSyncResponseDto,
  ReplyCommentRequestDto,
  UpdateCommentSettingsRequestDto,
} from './dto.js';

/** Comentários (Onda 6) — contrato em packages/shared/src/contracts/comments.ts. */
@ApiTags('comments')
@Controller('comments')
@Roles(...ROLE_GROUPS.ALL)
export class CommentsController {
  constructor(private readonly service: CommentsService) {}

  @Get()
  @Roles(...ROLE_GROUPS.ALL)
  @ZodResponse({
    status: 200,
    type: CommentListResponseDto,
    description: 'Comentários da área, mais recentes primeiro',
  })
  list(@Query() query: CommentListQueryDto, @Auth() auth: AuthContext): Promise<CommentListResponse> {
    return this.service.list(auth, query);
  }

  @Get('summary')
  @Roles(...ROLE_GROUPS.ALL)
  @ZodResponse({
    status: 200,
    type: CommentSummaryDto,
    description: 'Contagem por situação e perfis sem permissão',
  })
  summary(@Auth() auth: AuthContext): Promise<CommentSummary> {
    return this.service.summary(auth);
  }

  @Get('settings')
  @Roles(...ROLE_GROUPS.ALL)
  @ZodResponse({ status: 200, type: CommentSettingsDto, description: 'Preferências de comentários da área' })
  getSettings(@Auth() auth: AuthContext): Promise<CommentSettings> {
    return this.service.getSettings(auth);
  }

  @Put('settings')
  @Roles(...ROLE_GROUPS.ALL)
  @ZodResponse({ status: 200, type: CommentSettingsDto, description: 'Preferências gravadas' })
  updateSettings(
    @Body() body: UpdateCommentSettingsRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<CommentSettings> {
    return this.service.updateSettings(auth, body, request);
  }

  @Post('sync')
  @Roles(...ROLE_GROUPS.ALL)
  @HttpCode(202)
  @ZodResponse({
    status: 202,
    type: CommentSyncResponseDto,
    description: 'Coleta pedida; os comentários chegam pelo tempo real',
  })
  sync(@Auth() auth: AuthContext): Promise<CommentSyncResponse> {
    return this.service.sync(auth);
  }

  @Post(':id/suggest')
  @Roles(...ROLE_GROUPS.ALL)
  @HttpCode(200)
  @ZodResponse({ status: 200, type: CommentDto, description: 'Comentário com a sugestão da IA' })
  suggest(@Param() params: IdParamDto, @Auth() auth: AuthContext): Promise<Comment> {
    return this.service.suggest(auth, params.id);
  }

  @Post(':id/reply')
  @Roles(...ROLE_GROUPS.ALL)
  @HttpCode(200)
  @ZodResponse({ status: 200, type: CommentDto, description: 'Resposta aprovada; o envio sai pela fila' })
  reply(
    @Param() params: IdParamDto,
    @Body() body: ReplyCommentRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Comment> {
    return this.service.reply(auth, params.id, body, request);
  }

  @Post(':id/ignore')
  @Roles(...ROLE_GROUPS.ALL)
  @HttpCode(200)
  @ZodResponse({ status: 200, type: CommentDto, description: 'Comentário ignorado' })
  ignore(@Param() params: IdParamDto, @Auth() auth: AuthContext, @Req() request: Request): Promise<Comment> {
    return this.service.ignore(auth, params.id, request);
  }

  @Post(':id/restore')
  @Roles(...ROLE_GROUPS.ALL)
  @HttpCode(200)
  @ZodResponse({ status: 200, type: CommentDto, description: 'Comentário de volta à caixa' })
  restore(@Param() params: IdParamDto, @Auth() auth: AuthContext, @Req() request: Request): Promise<Comment> {
    return this.service.restore(auth, params.id, request);
  }
}
