import { z } from 'zod';
import { roleSchema, userStatusSchema } from '../enums.js';
import { emailSchema, idSchema, isoDateTimeSchema, newPasswordSchema, personNameSchema } from '../fields.js';
import { pageQuerySchema, paginatedSchema } from '../pagination.js';
import { workspaceRefSchema } from './auth.js';

/**
 * USUÁRIOS E ÁREAS DE TRABALHO — só ADMIN (seção "Usuários" da aba Configurações).
 *
 *   GET   /workspaces              ADMIN → WorkspaceListResponse   (todas, com contagens)
 *   POST  /workspaces              ADMIN → 201 Workspace
 *   PATCH /workspaces/:id          ADMIN → Workspace               (nome, ativa/inativa)
 *
 *   GET   /users                   ADMIN → UserListResponse        (todas as áreas; filtros abaixo)
 *   POST  /users                   ADMIN → 201 User                (senha inicial definida pelo Admin; o usuário
 *                                                                   troca no primeiro acesso)
 *   GET   /users/:id               ADMIN → User
 *   PATCH /users/:id               ADMIN → User                    (nome, e-mail, perfil, área)
 *   POST  /users/:id/block         ADMIN → User                    (derruba as sessões na hora)
 *   POST  /users/:id/unblock       ADMIN → User
 *   POST  /users/:id/password      ADMIN → User                    (nova senha inicial; mustChangePassword = true;
 *                                                                   derruba as sessões)
 *
 * Regras: e-mail único no sistema (EMAIL_IN_USE). Não é possível bloquear a si mesmo nem tirar o próprio perfil
 * de ADMIN (SELF_ACTION_FORBIDDEN), nem bloquear/rebaixar o último ADMIN ativo (LAST_ADMIN). Desativar uma área
 * impede o login dos usuários dela (WORKSPACE_INACTIVE) e pausa as publicações agendadas dela; a área do próprio
 * Admin não pode ser desativada (SELF_ACTION_FORBIDDEN). Nome de área é único, sem diferenciar maiúsculas
 * (CONFLICT). Desativar uma área derruba as sessões dos usuários dela. Trocar a senha de si mesmo por
 * /users/:id/password devolve SELF_ACTION_FORBIDDEN (a própria senha se troca em /me/password).
 * Criar um usuário em área desativada, ou mover um usuário (inclusive o próprio Admin) para uma, é recusado com
 * 409 WORKSPACE_INACTIVE, com `details` no campo `workspaceId`; editar outros campos de quem já está em área
 * desativada continua permitido.
 */

// ── Áreas de trabalho ───────────────────────────────────────────────────────
export const workspaceNameSchema = z
  .string({ error: 'Informe o nome da área' })
  .trim()
  .min(2, 'Informe o nome da área')
  .max(80, 'Nome muito longo');

export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string(),
  active: z.boolean(),
  userCount: z.number().int(),
  blockCount: z.number().int(),
  createdAt: isoDateTimeSchema,
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const workspaceListResponseSchema = z.object({ items: z.array(workspaceSchema) });
export type WorkspaceListResponse = z.infer<typeof workspaceListResponseSchema>;

export const createWorkspaceRequestSchema = z.object({ name: workspaceNameSchema });
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>;

export const updateWorkspaceRequestSchema = z
  .object({ name: workspaceNameSchema.optional(), active: z.boolean().optional() })
  .refine((value) => value.name !== undefined || value.active !== undefined, {
    error: 'Informe o que deseja alterar',
  });
export type UpdateWorkspaceRequest = z.infer<typeof updateWorkspaceRequestSchema>;

// ── Usuários ────────────────────────────────────────────────────────────────
export const userSchema = z.object({
  id: idSchema,
  role: roleSchema,
  status: userStatusSchema,
  name: z.string(),
  email: z.string(),
  photoUrl: z.string().nullable(),
  mustChangePassword: z.boolean(),
  workspace: workspaceRefSchema,
  lastLoginAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type User = z.infer<typeof userSchema>;

export const userListQuerySchema = pageQuerySchema.extend({
  /** Busca por nome ou e-mail. */
  search: z.string().trim().max(120).optional(),
  workspaceId: idSchema.optional(),
  role: roleSchema.optional(),
  status: userStatusSchema.optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

export const userListResponseSchema = paginatedSchema(userSchema);
export type UserListResponse = z.infer<typeof userListResponseSchema>;

export const createUserRequestSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  role: roleSchema,
  workspaceId: z.uuid({ error: 'Escolha a área de trabalho' }),
  /** Senha inicial; o usuário é obrigado a trocá-la no primeiro acesso. */
  initialPassword: newPasswordSchema,
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({
    name: personNameSchema.optional(),
    email: emailSchema.optional(),
    role: roleSchema.optional(),
    workspaceId: idSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'Informe o que deseja alterar',
  });
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export const resetUserPasswordRequestSchema = z.object({ initialPassword: newPasswordSchema });
export type ResetUserPasswordRequest = z.infer<typeof resetUserPasswordRequestSchema>;
