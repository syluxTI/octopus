import { Body, Controller, Get, Param, Patch, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type Profile, type ProfileListResponse, ROLE_GROUPS } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext, AuthWorkspace } from '../../common/auth/auth.types.js';
import { ActiveWorkspace, Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import { ProfileDto, ProfileListQueryDto, ProfileListResponseDto, UpdateProfileRequestDto } from './dto.js';
import { ProfilesService } from './profiles.service.js';

/** Perfis ("tentáculos") — os dois perfis de acesso, na área de trabalho ativa. Contrato: contracts/connections.ts. */
@ApiTags('connections')
@Controller('profiles')
@Roles(...ROLE_GROUPS.ALL)
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Get()
  @ZodResponse({
    status: 200,
    type: ProfileListResponseDto,
    description: 'Lista plana para escolher destinos',
  })
  list(
    @Query() query: ProfileListQueryDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<ProfileListResponse> {
    return this.profiles.list(query, workspace.id);
  }

  @Patch(':id')
  @ZodResponse({
    status: 200,
    type: ProfileDto,
    description: 'Perfil ligado ou desligado na seleção de destinos',
  })
  update(
    @Param() params: IdParamDto,
    @Body() body: UpdateProfileRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Profile> {
    return this.profiles.update(params.id, body, auth, request);
  }
}
