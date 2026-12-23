import { z } from 'zod';
import { roleSchema } from '../enums.js';
import { currentPasswordSchema, emailSchema, idSchema, isoDateTimeSchema } from '../fields.js';

/**
 * ACESSO — sessão no servidor (cookie HttpOnly) + token CSRF em cabeçalho (RNF-07).
 *
 *   POST /auth/login     público   → SessionResponse (+ Set-Cookie)
 *   POST /auth/logout    ALL       → 204 (apaga o cookie; liberada com troca de senha pendente)
 *   GET  /auth/session   ALL       → SessionResponse (401 sem sessão; liberada com troca de senha pendente)
 *
 * Login por e-mail + senha. Falha sempre devolve INVALID_CREDENTIALS (não revela se o e-mail existe).
 * Tentativas: após N falhas na janela, ACCOUNT_LOCKED com retryAfterSeconds.
 * Usuário BLOCKED → ACCOUNT_BLOCKED; área desativada → WORKSPACE_INACTIVE.
 * Com `mustChangePassword = true` só /auth/session, /auth/logout e POST /me/password respondem; o resto
 * devolve PASSWORD_CHANGE_REQUIRED.
 *
 * ÁREA DE TRABALHO ATIVA: todo usuário tem a sua (`workspace`). O ADMIN pode operar em outra área enviando o
 * cabeçalho WORKSPACE_HEADER com o id dela; a API ignora o cabeçalho para CLIENT. `activeWorkspace` devolve a
 * área efetiva da requisição. Cabeçalho de ADMIN malformado: 422 VALIDATION_ERROR; área inexistente: 404 NOT_FOUND
 * (nunca cai em silêncio na área própria). O ADMIN pode operar em uma área desativada.
 */

export const CSRF_HEADER = 'x-csrf-token';
/** Só ADMIN: id da área de trabalho em que a requisição opera. */
export const WORKSPACE_HEADER = 'x-octopus-workspace';

export const workspaceRefSchema = z.object({
  id: idSchema,
  name: z.string(),
});
export type WorkspaceRef = z.infer<typeof workspaceRefSchema>;

export const sessionUserSchema = z.object({
  id: idSchema,
  role: roleSchema,
  name: z.string(),
  email: z.string(),
  /** "/api/v1/users/<id>/photo?v=<carimbo>" ou null (a tela mostra as iniciais). */
  photoUrl: z.string().nullable(),
  /** true enquanto a senha definida pelo Admin não for trocada. */
  mustChangePassword: z.boolean(),
  /** Área de trabalho do próprio usuário. */
  workspace: workspaceRefSchema,
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

export const sessionResponseSchema = z.object({
  user: sessionUserSchema,
  /** Área em que a requisição operou (para ADMIN pode ser diferente de user.workspace). */
  activeWorkspace: workspaceRefSchema,
  /** Enviar em X-CSRF-Token em toda requisição POST/PUT/PATCH/DELETE. */
  csrfToken: z.string(),
  /** Limite absoluto da sessão. */
  expiresAt: isoDateTimeSchema,
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: currentPasswordSchema,
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;
