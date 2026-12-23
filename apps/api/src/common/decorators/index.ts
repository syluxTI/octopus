import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Role } from '@octopus/shared';
import type { AuthContext, AuthSession, AuthUser, AuthWorkspace } from '../auth/auth.types.js';
import { AppException } from '../app-exception.js';

/**
 * Decoradores de rota e de parâmetro. Pertencem à coordenação (costura entre os módulos); os guardas que os
 * interpretam ficam em common/guards (agente api-base).
 */
export const IS_PUBLIC_KEY = 'octopus:isPublic';
export const ROLES_KEY = 'octopus:roles';
export const ALLOW_PASSWORD_CHANGE_KEY = 'octopus:allowPasswordChangeRequired';
export const RAW_RESPONSE_KEY = 'octopus:rawResponse';

/** Rota sem sessão (login, saúde, retorno do OAuth...). Sem isto, a rota exige sessão válida. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Perfis autorizados. Use os grupos: @Roles(...ROLE_GROUPS.ALL) ou @Roles(...ROLE_GROUPS.ADMIN_ONLY).
 * OBRIGATÓRIO em toda rota não pública: sem ele o RolesGuard nega (403).
 */
export const Roles = (...roles: readonly Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, [...roles]);

/** Libera a rota mesmo com troca de senha obrigatória pendente (sessão, logout, troca de senha). */
export const AllowPasswordChangeRequired = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_PASSWORD_CHANGE_KEY, true);

/**
 * Resposta que NÃO passa pelo schema de saída do contrato (download de arquivo, fluxo SSE, redirecionamento).
 * Use com parcimônia: toda rota com corpo JSON declara `@ZodResponse(...)`.
 */
export const RawResponse = (): MethodDecorator & ClassDecorator => SetMetadata(RAW_RESPONSE_KEY, true);

function requireAuth(context: ExecutionContext): AuthContext {
  const auth = context.switchToHttp().getRequest<Request>().auth;
  if (!auth) throw new AppException('UNAUTHENTICATED', 401, 'Sessão ausente ou expirada. Entre novamente.');
  return auth;
}

/** Contexto completo (usuário, sessão e área de trabalho efetiva). */
export const Auth = createParamDecorator((_data: unknown, context: ExecutionContext): AuthContext => {
  return requireAuth(context);
});

/** Usuário autenticado. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
  return requireAuth(context).user;
});

/** Sessão atual. */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthSession => {
    return requireAuth(context).session;
  },
);

/** Área de trabalho efetiva da requisição: use o `id` em TODA consulta de dados de negócio. */
export const ActiveWorkspace = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthWorkspace => {
    return requireAuth(context).workspace;
  },
);
