import { z } from 'zod';
import { roleSchema } from '../enums.js';
import {
  currentPasswordSchema,
  emailSchema,
  idSchema,
  isoDateTimeSchema,
  newPasswordSchema,
  personNameSchema,
} from '../fields.js';
import { workspaceRefSchema } from './auth.js';

/**
 * MINHA CONTA — aba Configurações (RF-26, RF-27).
 *
 *   GET    /me            ALL → MyAccount
 *   PATCH  /me            ALL → MyAccount        (nome e/ou e-mail; trocar o e-mail exige a senha atual)
 *   PUT    /me/photo      ALL → MyAccount        (multipart, campo "file": JPEG, PNG ou WebP até PHOTO_MAX_BYTES)
 *   DELETE /me/photo      ALL → MyAccount
 *   POST   /me/password   ALL → SessionResponse  (confere a senha atual, troca, derruba as OUTRAS sessões e
 *                                                 devolve a sessão atual com mustChangePassword = false;
 *                                                 liberada com troca de senha pendente)
 *
 *   GET /users/:id/photo  ALL → bytes da foto (Cache-Control privado; 404 sem foto). CLIENT só vê fotos da própria área.
 *
 * Erros: EMAIL_IN_USE, CURRENT_PASSWORD_INVALID, WEAK_PASSWORD (senha comum ou igual ao e-mail/nome),
 * FILE_TYPE_NOT_ALLOWED, FILE_TOO_LARGE.
 *
 * SENHA ATUAL ERRADA TEM LIMITE (troca de senha e de e-mail): na 5ª tentativa errada em 15 minutos a sessão é
 * encerrada (401 UNAUTHENTICATED; auditoria `me.password_check_locked`) e, até a janela liberar, essas duas rotas
 * respondem 429 RATE_LIMITED para o usuário, em qualquer sessão. Acertar a senha zera a contagem.
 */

/** Foto de perfil: 2 MiB. */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const myAccountSchema = z.object({
  id: idSchema,
  role: roleSchema,
  name: z.string(),
  email: z.string(),
  photoUrl: z.string().nullable(),
  workspace: workspaceRefSchema,
  lastLoginAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type MyAccount = z.infer<typeof myAccountSchema>;

export const updateMyAccountRequestSchema = z
  .object({
    name: personNameSchema.optional(),
    email: emailSchema.optional(),
    /** Obrigatória quando `email` muda. */
    currentPassword: currentPasswordSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.email !== undefined, {
    error: 'Informe o que deseja alterar',
  });
export type UpdateMyAccountRequest = z.infer<typeof updateMyAccountRequestSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: currentPasswordSchema,
  newPassword: newPasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
