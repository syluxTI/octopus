import { type CanActivate, type ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../app-exception.js';
import { ROLES_KEY } from '../decorators/index.js';
import { isPublic } from './session.guard.js';

const FORBIDDEN_MESSAGE = 'Você não tem permissão para acessar este recurso.';

/** Perfis com negação por padrão: toda rota não pública PRECISA declarar @Roles(...); sem ele, 403. */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (isPublic(this.reflector, context)) return true;
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) {
      this.logger.error(
        `Rota sem @Roles(): ${context.getClass().name}.${context.getHandler().name}: acesso negado por padrão`,
      );
      throw new AppException('FORBIDDEN', 403, FORBIDDEN_MESSAGE);
    }
    const user = context.switchToHttp().getRequest<Request>().auth?.user;
    if (!user || !roles.includes(user.role)) throw new AppException('FORBIDDEN', 403, FORBIDDEN_MESSAGE);
    return true;
  }
}
