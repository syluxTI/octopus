import { changePasswordRequestSchema, PASSWORD_MIN_LENGTH } from '@octopus/shared';
import { z } from 'zod';

/**
 * Formulário de troca de senha: os campos do contrato (POST /me/password) + a confirmação, que só existe na
 * tela. A força da senha (senhas comuns, igual ao e-mail) é conferida pela API (WEAK_PASSWORD).
 */
export const passwordFormSchema = changePasswordRequestSchema
  .extend({ confirmPassword: z.string({ error: 'Repita a nova senha' }).min(1, 'Repita a nova senha') })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    error: 'As senhas não conferem',
  })
  .refine((value) => value.newPassword !== value.currentPassword, {
    path: ['newPassword'],
    error: 'A nova senha precisa ser diferente da atual',
  });
export type PasswordFormValues = z.infer<typeof passwordFormSchema>;

export const PASSWORD_HINT = `Pelo menos ${PASSWORD_MIN_LENGTH} caracteres. Evite senhas óbvias ou iguais ao seu e-mail.`;
