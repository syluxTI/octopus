import { isIP } from 'node:net';
import type { Request } from 'express';

export interface ClientInfo {
  /** null quando não foi possível determinar um IP válido. */
  ip: string | null;
  /** Truncado em 512 caracteres. */
  userAgent: string | null;
}

export const USER_AGENT_MAX_LENGTH = 512;

/** IP e agente do usuário da requisição. `req.ip` já respeita TRUST_PROXY. */
export function getClientInfo(req: Pick<Request, 'ip' | 'headers'>): ClientInfo {
  const raw = req.ip ?? '';
  const ip = raw.startsWith('::ffff:') && isIP(raw.slice(7)) === 4 ? raw.slice(7) : raw;
  const agent = req.headers['user-agent'];
  return {
    ip: isIP(ip) ? ip : null,
    userAgent: typeof agent === 'string' && agent.length > 0 ? agent.slice(0, USER_AGENT_MAX_LENGTH) : null,
  };
}

/** requestId da requisição (definido pelo pino-http). */
export function getRequestId(req: Request & { id?: unknown }): string | undefined {
  if (typeof req.id === 'string' && req.id.length > 0) return req.id;
  if (typeof req.id === 'number') return String(req.id);
  return undefined;
}
