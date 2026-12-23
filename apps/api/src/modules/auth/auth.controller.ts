import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ROLE_GROUPS, type SessionResponse } from '@octopus/shared';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AllowPasswordChangeRequired, Auth, Public, Roles } from '../../common/decorators/index.js';
import { clearSessionCookie, setSessionCookie } from '../../common/http/cookies.js';
import { AppConfig } from '../../config/app-config.js';
import { AuthService } from './auth.service.js';
import { LoginRequestDto, SessionResponseDto } from './dto.js';

/** Acesso — contrato em packages/shared/src/contracts/auth.ts. */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfig,
  ) {}

  @Post('login')
  @Public()
  @HttpCode(200)
  @ZodResponse({ status: 200, type: SessionResponseDto, description: 'Sessão criada (cookie HttpOnly)' })
  async login(
    @Body() body: LoginRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const result = await this.auth.login(body, request);
    setSessionCookie(this.config, res, result.token, result.expiresAt);
    return result.response;
  }

  @Post('logout')
  @Roles(...ROLE_GROUPS.ALL)
  @AllowPasswordChangeRequired()
  @HttpCode(204)
  async logout(
    @Auth() auth: AuthContext,
    @Req() request: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(auth, request);
    clearSessionCookie(this.config, res);
  }

  @Get('session')
  @Roles(...ROLE_GROUPS.ALL)
  @AllowPasswordChangeRequired()
  @ZodResponse({ status: 200, type: SessionResponseDto, description: 'Sessão atual' })
  session(@Auth() auth: AuthContext): Promise<SessionResponse> {
    return this.auth.currentSession(auth);
  }
}
