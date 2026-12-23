import { zodResolver } from '@hookform/resolvers/zod';
import type { SessionResponse } from '@octopus/shared';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Button, Field, InlineAlert, PasswordInput } from '@/design-system';
import { applyApiError } from '@/lib/form-errors';
import { PASSWORD_HINT, passwordFormSchema, type PasswordFormValues } from './password-form';
import { useChangePassword } from './session';

export interface ChangePasswordFormProps {
  /** Rótulo do campo da senha atual (no primeiro acesso é a senha recebida do administrador). */
  currentLabel?: string;
  submitLabel: string;
  /** Chamado depois que a API confirma a troca (a sessão já foi atualizada). */
  onDone?: (session: SessionResponse) => void;
  /** Botões extras ao lado do envio (ex.: "Sair"). */
  secondaryAction?: ReactNode;
}

const FIELDS = ['currentPassword', 'newPassword', 'confirmPassword'] as const;

/** Troca de senha (POST /me/password): senha atual, nova e confirmação, com os erros do contrato nos campos. */
export function ChangePasswordForm({
  currentLabel = 'Senha atual',
  submitLabel,
  onDone,
  secondaryAction,
}: ChangePasswordFormProps) {
  const changePassword = useChangePassword();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordFormSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const { errors } = form.formState;

  const onSubmit = form.handleSubmit(({ currentPassword, newPassword }) => {
    setFormError(null);
    changePassword.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: (session) => {
          form.reset();
          onDone?.(session);
        },
        onError: (error) =>
          setFormError(
            applyApiError(error, form.setError, FIELDS, {
              CURRENT_PASSWORD_INVALID: 'currentPassword',
              WEAK_PASSWORD: 'newPassword',
            }),
          ),
      },
    );
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <Field label={currentLabel} error={errors.currentPassword?.message} required>
        <PasswordInput autoComplete="current-password" {...form.register('currentPassword')} />
      </Field>
      <Field label="Nova senha" hint={PASSWORD_HINT} error={errors.newPassword?.message} required>
        <PasswordInput autoComplete="new-password" {...form.register('newPassword')} />
      </Field>
      <Field label="Repita a nova senha" error={errors.confirmPassword?.message} required>
        <PasswordInput autoComplete="new-password" {...form.register('confirmPassword')} />
      </Field>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" loading={changePassword.isPending}>
          {submitLabel}
        </Button>
        {secondaryAction}
      </div>
    </form>
  );
}
