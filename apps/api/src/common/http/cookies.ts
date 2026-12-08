import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../../config/app-config.js';

/** Cookie de sessão: HttpOnly + SameSite=Strict; Secure conforme COOKIE_SECURE (obrigatório em produção). */
export function sessionCookieOptions(config: AppConfig, expires: Date): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.env.COOKIE_SECURE,
    path: '/', // o prefixo __Host- exige Path=/ e nenhum Domain
    expires,
  };
}

export function readSessionCookie(config: AppConfig, req: Request): string | null {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[config.sessionCookieName];
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}

export function setSessionCookie(config: AppConfig, res: Response, token: string, expires: Date): void {
  res.cookie(config.sessionCookieName, token, sessionCookieOptions(config, expires));
}

export function clearSessionCookie(config: AppConfig, res: Response): void {
  const { expires: _expires, ...options } = sessionCookieOptions(config, new Date(0));
  res.clearCookie(config.sessionCookieName, options);
}
