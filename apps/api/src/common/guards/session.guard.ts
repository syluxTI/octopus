import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { idSchema, STREAM_WORKSPACE_PARAM, WORKSPACE_HEADER } from '@octopus/shared';
import type { Request, Response } from 'express';
import { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { SessionService } from '../../modules/auth/session.service.js';
import { AppException } from '../app-exception.js';
import type { AuthWorkspace } from '../auth/auth.types.js';
import { IS_PUBLIC_KEY } from '../decorators/index.js';
import { clearSessionCookie, readSessionCookie } from '../http/cookies.js';

const UNAUTHENTICATED_MESSAGE = 'Sessão ausente ou expirada. Entre novamente.';

/**
 * Cookie -> sessions.token_hash. Confere revogação, limite absoluto, inatividade, usuário ACTIVE e área ativa,
 * e preenche `request.auth` (usuário, sessão e área de trabalho EFETIVA). Rotas @Public() passam direto.
 *
 * Área efetiva: a do usuário. Só para ADMIN, o cabeçalho WORKSPACE_HEADER troca a área da requisição; se o
 * cabeçalho vier com um id malformado ou inexistente a requisição é RECUSADA (operar em silêncio na área errada
 * seria pior do que um erro). Para CLIENT o cabeçalho é ignorado. No GET /stream, e só nele, a área também pode
 * vir no parâmetro de consulta STREAM_WORKSPACE_PARAM, porque o EventSource do navegador não envia cabeçalhos.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (isPublic(this.reflector, context)) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const token = readSessionCookie(this.config, req);
    const found = token ? await this.sessions.findByToken(token) : null;
    const now = new Date();
    if (!found || !this.sessions.isAlive(found, now) || found.user.status !== 'ACTIVE') {
      if (token) clearSessionCookie(this.config, http.getResponse<Response>());
      throw new AppException('UNAUTHENTICATED', 401, UNAUTHENTICATED_MESSAGE);
    }
    const { user } = found;
    if (!user.workspace.active) {
      throw new AppException(
        'WORKSPACE_INACTIVE',
        403,
        'Sua área de trabalho está desativada. Fale com o administrador.',
      );
    }

    const workspace = await this.effectiveWorkspace(req, user);
    await this.sessions.touch(found, now);
    req.auth = {
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        email: user.email,
        workspaceId: user.workspaceId,
        mustChangePassword: user.mustChangePassword,
      },
      session: { id: found.id, expiresAt: found.expiresAt },
      workspace,
    };
    return true;
  }

  private async effectiveWorkspace(
    req: Request,
    user: { role: string; workspace: { id: string; name: string } },
  ): Promise<AuthWorkspace> {
    const own = { id: user.workspace.id, name: user.workspace.name };
    if (user.role !== 'ADMIN') return own;
    const header = req.headers[WORKSPACE_HEADER] ?? streamWorkspaceParam(req);
    if (header === undefined || header === '') return own;
    const id = typeof header === 'string' ? idSchema.safeParse(header.trim()) : null;
    if (!id?.success) {
      throw new AppException('VALIDATION_ERROR', 422, 'Área de trabalho inválida.', {
        details: [{ path: WORKSPACE_HEADER, message: 'Identificador inválido' }],
      });
    }
    if (id.data === own.id) return own;
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: id.data },
      select: { id: true, name: true },
    });
    if (!workspace) throw new AppException('NOT_FOUND', 404, 'Área de trabalho não encontrada.');
    return workspace;
  }
}

/** Área informada na consulta do GET /stream (ver STREAM_WORKSPACE_PARAM). Em qualquer outra rota: nada. */
function streamWorkspaceParam(req: Request): string | undefined {
  if (req.method !== 'GET' || !req.path.endsWith('/stream')) return undefined;
  const value = req.query[STREAM_WORKSPACE_PARAM];
  return typeof value === 'string' ? value : undefined;
}

export function isPublic(reflector: Reflector, context: ExecutionContext): boolean {
  return (
    reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]) === true
  );
}
