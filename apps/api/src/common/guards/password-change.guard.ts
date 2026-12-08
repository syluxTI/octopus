import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppException } from '../app-exception.js';
import { ALLOW_PASSWORD_CHANGE_KEY } from '../decorators/index.js';
import { isPublic } from './session.guard.js';

/** Senha definida pelo Admin ainda não trocada: só respondem as rotas com @AllowPasswordChangeRequired(). */
@Injectable()
export class PasswordChangeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (isPublic(this.reflector, context)) return true;
    const user = context.switchToHttp().getRequest<Request>().auth?.user;
    if (!user?.mustChangePassword) return true;
    const allowed = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_PASSWORD_CHANGE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed) return true;
    throw new AppException(
      'PASSWORD_CHANGE_REQUIRED',
      403,
      'Você precisa trocar a senha inicial antes de continuar.',
    );
  }
}
