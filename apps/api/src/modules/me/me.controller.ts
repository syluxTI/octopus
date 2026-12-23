import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { type MyAccount, ROLE_GROUPS, type SessionResponse } from '@octopus/shared';
import type { Request } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AllowPasswordChangeRequired, Auth, Roles } from '../../common/decorators/index.js';
import { SessionResponseDto } from '../auth/dto.js';
import { ChangePasswordRequestDto, MyAccountDto, UpdateMyAccountRequestDto } from './dto.js';
import { MeService } from './me.service.js';
import { PHOTO_UPLOAD_LIMITS, PhotoUploadErrorInterceptor } from './photo.js';

/** Minha conta (RF-26, RF-27) — contrato em packages/shared/src/contracts/me.ts. */
@ApiTags('me')
@Controller('me')
@Roles(...ROLE_GROUPS.ALL)
export class MeController {
  constructor(private readonly service: MeService) {}

  @Get()
  @ZodResponse({ status: 200, type: MyAccountDto, description: 'Conta do usuário autenticado' })
  get(@Auth() auth: AuthContext): Promise<MyAccount> {
    return this.service.get(auth);
  }

  @Patch()
  @ZodResponse({ status: 200, type: MyAccountDto, description: 'Nome e/ou e-mail atualizados' })
  update(
    @Body() body: UpdateMyAccountRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<MyAccount> {
    return this.service.update(auth, body, request);
  }

  @Put('photo')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(PhotoUploadErrorInterceptor, FileInterceptor('file', { limits: PHOTO_UPLOAD_LIMITS }))
  @ZodResponse({ status: 200, type: MyAccountDto, description: 'Foto atualizada' })
  setPhoto(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<MyAccount> {
    if (!file) {
      throw new AppException('VALIDATION_ERROR', 422, 'Anexe a foto.', {
        details: [{ path: 'file', message: 'Anexe a foto' }],
      });
    }
    return this.service.setPhoto(auth, file.buffer, request);
  }

  @Delete('photo')
  @ZodResponse({ status: 200, type: MyAccountDto, description: 'Foto removida (a tela mostra as iniciais)' })
  removePhoto(@Auth() auth: AuthContext, @Req() request: Request): Promise<MyAccount> {
    return this.service.removePhoto(auth, request);
  }

  @Post('password')
  @AllowPasswordChangeRequired()
  @HttpCode(200)
  @ZodResponse({
    status: 200,
    type: SessionResponseDto,
    description: 'Senha trocada; outras sessões encerradas',
  })
  changePassword(
    @Body() body: ChangePasswordRequestDto,
    @Auth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<SessionResponse> {
    return this.service.changePassword(auth, body, request);
  }
}
