import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ROLE_GROUPS, type Workspace, type WorkspaceListResponse } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import {
  CreateWorkspaceRequestDto,
  UpdateWorkspaceRequestDto,
  WorkspaceDto,
  WorkspaceListResponseDto,
} from './dto.js';
import { WorkspacesService } from './workspaces.service.js';

/** Áreas de trabalho — só ADMIN. Contrato em packages/shared/src/contracts/users.ts. */
@ApiTags('workspaces')
@Controller('workspaces')
@Roles(...ROLE_GROUPS.ADMIN_ONLY)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  @ZodResponse({ status: 200, type: WorkspaceListResponseDto, description: 'Todas as áreas, com contagens' })
  list(): Promise<WorkspaceListResponse> {
    return this.workspaces.list();
  }

  @Post()
  @ZodResponse({ status: 201, type: WorkspaceDto, description: 'Área criada' })
  create(
    @Body() body: CreateWorkspaceRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Workspace> {
    return this.workspaces.create(body, auth, request);
  }

  @Patch(':id')
  @ZodResponse({ status: 200, type: WorkspaceDto, description: 'Área atualizada' })
  update(
    @Param() params: IdParamDto,
    @Body() body: UpdateWorkspaceRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<Workspace> {
    return this.workspaces.update(params.id, body, auth, request);
  }
}
