import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CSRF_HEADER } from '@octopus/shared';
import type { Request } from 'express';
import { AppConfig } from '../../config/app-config.js';
import { SessionService } from '../../modules/auth/session.service.js';
import { AppException } from '../app-exception.js';
import { safeEqual } from '../crypto/tokens.js';
import { isPublic } from './session.guard.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_MESSAGE = 'Requisição recusada por segurança. Recarregue a página e tente novamente.';

/**
 * Métodos não seguros (POST/PUT/PATCH/DELETE):
 *  1. Origin (ou Sec-Fetch-Site), quando presente, precisa ser a origem do sistema (`config.appOrigin`). Vale
 *     também para rotas públicas: um site de terceiros não consegue disparar o login no navegador de alguém.
 *     Chamadas de servidor para servidor (sem Origin) não são afetadas.
 *  2. Rotas autenticadas exigem o cabeçalho CSRF_HEADER = HMAC do id da sessão. Rotas @Public() ficam fora
 *     desta exigência (não há sessão).
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly allowedOrigins: Set<string>;

  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    config: AppConfig,
  ) {
    this.allowedOrigins = buildAllowedOrigins(config);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;

    const origin = req.headers['origin'];
    const fetchSite = req.headers['sec-fetch-site'];
    if (typeof origin === 'string') {
      if (!this.allowedOrigins.has(origin)) throw csrfError();
    } else if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      throw csrfError();
    }

    if (isPublic(this.reflector, context)) return true;
    const auth = req.auth;
    const header = req.headers[CSRF_HEADER];
    if (
      !auth ||
      typeof header !== 'string' ||
      !safeEqual(header, this.sessions.csrfTokenFor(auth.session.id))
    ) {
      throw csrfError();
    }
    return true;
  }
}

function csrfError(): AppException {
  return new AppException('CSRF_INVALID', 403, CSRF_MESSAGE);
}

/**
 * Origens aceitas: a do sistema (APP_URL). Fora de produção entram também as de CORS_ORIGINS e os apelidos de
 * loopback da APP_URL ("localhost" e "127.0.0.1" são o mesmo servidor de desenvolvimento).
 */
export function buildAllowedOrigins(config: AppConfig): Set<string> {
  const origins = new Set<string>([config.appOrigin]);
  if (config.isProduction) return origins;
  for (const extra of (config.env.CORS_ORIGINS ?? '').split(',')) {
    const trimmed = extra.trim();
    if (trimmed) origins.add(trimmed);
  }
  const url = new URL(config.appOrigin);
  const twins: Record<string, string[]> = {
    localhost: ['127.0.0.1', '[::1]'],
    '127.0.0.1': ['localhost', '[::1]'],
    '[::1]': ['localhost', '127.0.0.1'],
  };
  for (const host of twins[url.hostname] ?? []) {
    origins.add(`${url.protocol}//${host}${url.port ? `:${url.port}` : ''}`);
  }
  return origins;
}
