import { Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerModuleOptions } from '@nestjs/throttler';
import type { Request } from 'express';
import { AppConfig } from '../../config/app-config.js';
import { sha256Hex } from '../crypto/tokens.js';

/** O teto por IP é este múltiplo do limite por sessão (várias pessoas atrás do mesmo roteador). */
const IP_CEILING_FACTOR = 5;

/**
 * Limite geral de requisições (em memória, por processo): THROTTLE_ANON_PER_MINUTE por IP sem cookie de sessão,
 * THROTTLE_USER_PER_MINUTE por sessão. Como este guarda roda ANTES da validação da sessão, o cookie só separa o
 * balde; o segundo limitador ("teto por IP") impede que cookies inventados criem baldes sem fim.
 */
export function buildThrottlerOptions(config: AppConfig): ThrottlerModuleOptions {
  const { env } = config;
  const cookieName = config.sessionCookieName;
  const sessionCookie = (request: Request): string | null => {
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[cookieName];
    return typeof token === 'string' && token.length > 0 ? token : null;
  };
  const ipOf = (request: Request): string => `ip:${request.ip ?? 'unknown'}`;
  return {
    throttlers: [
      {
        name: 'default',
        ttl: 60_000,
        limit: (context) =>
          sessionCookie(context.switchToHttp().getRequest<Request>())
            ? env.THROTTLE_USER_PER_MINUTE
            : env.THROTTLE_ANON_PER_MINUTE,
        getTracker: (req) => {
          const request = req as unknown as Request;
          const token = sessionCookie(request);
          return Promise.resolve(token ? `session:${sha256Hex(token).slice(0, 24)}` : ipOf(request));
        },
      },
      {
        name: 'ip-ceiling',
        ttl: 60_000,
        limit: Math.max(env.THROTTLE_USER_PER_MINUTE * IP_CEILING_FACTOR, env.THROTTLE_ANON_PER_MINUTE),
        getTracker: (req) => Promise.resolve(ipOf(req as unknown as Request)),
      },
    ],
  };
}

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {}
