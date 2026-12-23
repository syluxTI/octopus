import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ROLE_GROUPS, type User, type UserListResponse } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Auth, Roles } from '../../common/decorators/index.js';
import { IdParamDto } from '../../common/dto/id-param.dto.js';
import {
  CreateUserRequestDto,
  ResetUserPasswordRequestDto,
  UpdateUserRequestDto,
  UserDto,
  UserListQueryDto,
  UserListResponseDto,
} from './dto.js';
import { UsersService } from './users.service.js';

/** Usuários — só ADMIN. Contrato em packages/shared/src/contracts/users.ts. */
@ApiTags('users')
@Controller('users')
@Roles(...ROLE_GROUPS.ADMIN_ONLY)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ZodResponse({ status: 200, type: UserListResponseDto, description: 'Usuários de todas as áreas' })
  list(@Query() query: UserListQueryDto): Promise<UserListResponse> {
    return this.users.list(query);
  }

  @Post()
  @ZodResponse({ status: 201, type: UserDto, description: 'Usuário criado com senha inicial' })
  create(
    @Body() body: CreateUserRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<User> {
    return this.users.create(body, auth, request);
  }

  @Get(':id')
  @ZodResponse({ status: 200, type: UserDto, description: 'Usuário' })
  get(@Param() params: IdParamDto): Promise<User> {
    return this.users.get(params.id);
  }

  @Patch(':id')
  @ZodResponse({ status: 200, type: UserDto, description: 'Usuário atualizado' })
  update(
    @Param() params: IdParamDto,
    @Body() body: UpdateUserRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<User> {
    return this.users.update(params.id, body, auth, request);
  }

  @Post(':id/block')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: UserDto, description: 'Usuário bloqueado; sessões encerradas' })
  block(@Param() params: IdParamDto, @Auth() auth: AuthContext, @Req() request: Request): Promise<User> {
    return this.users.block(params.id, auth, request);
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: UserDto, description: 'Usuário desbloqueado' })
  unblock(@Param() params: IdParamDto, @Auth() auth: AuthContext, @Req() request: Request): Promise<User> {
    return this.users.unblock(params.id, auth, request);
  }

  @Post(':id/password')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: UserDto, description: 'Nova senha inicial definida; sessões encerradas' })
  resetPassword(
    @Param() params: IdParamDto,
    @Body() body: ResetUserPasswordRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<User> {
    return this.users.resetPassword(params.id, body, auth, request);
  }
}
