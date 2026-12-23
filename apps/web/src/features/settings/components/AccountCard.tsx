import { zodResolver } from '@hookform/resolvers/zod';
import {
  emailSchema,
  PASSWORD_MAX_LENGTH,
  personNameSchema,
  PHOTO_MAX_BYTES,
  PHOTO_MIME_TYPES,
  ROLE_LABELS,
  updateMyAccountRequestSchema,
  type UpdateMyAccountRequest,
} from '@octopus/shared';
import { useId, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import {
  Button,
  Card,
  CardHeader,
  Field,
  formatRelativeDateTime,
  ImageUpload,
  InlineAlert,
  Input,
  notify,
  PasswordInput,
} from '@/design-system';
import { useCurrentUser } from '@/features/auth/session';
import { errorMessage } from '@/lib/api';
import { applyApiError } from '@/lib/form-errors';
import { useMyAccount, useRemoveMyPhoto, useUpdateMyAccount, useUploadMyPhoto } from '../queries';

/** Campos da tela; o pedido enviado (só o que mudou) é validado por `updateMyAccountRequestSchema`. */
const accountFormSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  currentPassword: z.string().max(PASSWORD_MAX_LENGTH, 'Senha inválida'),
});
type AccountFormValues = z.infer<typeof accountFormSchema>;
const FIELDS = ['name', 'email', 'currentPassword'] as const;

/** Minha conta (RF-26): foto, nome e e-mail. Trocar o e-mail pede a senha atual. */
export function AccountCard() {
  const titleId = useId();
  const sessionUser = useCurrentUser();
  const account = useMyAccount();
  const update = useUpdateMyAccount();
  const uploadPhoto = useUploadMyPhoto();
  const removePhoto = useRemoveMyPhoto();
  const [formError, setFormError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | undefined>(undefined);

  // A sessão já tem nome, e-mail e foto: o formulário abre preenchido e acompanha GET /me.
  const current = account.data ?? sessionUser;
  const form = useForm<AccountFormValues>({
    resolver: zodResolver(accountFormSchema),
    values: { name: current.name, email: current.email, currentPassword: '' },
    resetOptions: { keepDirtyValues: true },
  });
  const { errors, isDirty } = form.formState;
  // `resetOptions` (acima) também vale para reset() manual: aqui o que foi digitado tem de sair de verdade.
  const resetTo = (values?: AccountFormValues) => form.reset(values, { keepDirtyValues: false });
  const typedEmail = useWatch({ control: form.control, name: 'email' });
  const emailChanged = typedEmail.trim().toLowerCase() !== current.email.toLowerCase();

  const onSubmit = form.handleSubmit((values) => {
    setFormError(null);
    const changes: UpdateMyAccountRequest = {};
    if (values.name !== current.name) changes.name = values.name;
    if (values.email !== current.email.toLowerCase()) {
      if (!values.currentPassword) {
        form.setError('currentPassword', { message: 'Informe a senha atual para trocar o e-mail' }, { shouldFocus: true });
        return;
      }
      changes.email = values.email;
      changes.currentPassword = values.currentPassword;
    }
    const request = updateMyAccountRequestSchema.safeParse(changes);
    if (!request.success) {
      setFormError(request.error.issues[0]?.message ?? 'Informe o que deseja alterar');
      return;
    }
    update.mutate(request.data, {
      onSuccess: (saved) => {
        resetTo({ name: saved.name, email: saved.email, currentPassword: '' });
        notify.success('Conta atualizada');
      },
      onError: (error) =>
        setFormError(
          applyApiError(error, form.setError, FIELDS, {
            EMAIL_IN_USE: 'email',
            CURRENT_PASSWORD_INVALID: 'currentPassword',
          }),
        ),
    });
  });

  return (
    <Card as="section" aria-labelledby={titleId}>
      <CardHeader titleId={titleId} title="Minha conta" description="Seu nome, e-mail de acesso e foto de perfil." />

      <ImageUpload
        label="Foto de perfil"
        name={current.name}
        currentUrl={current.photoUrl}
        accept={PHOTO_MIME_TYPES}
        maxBytes={PHOTO_MAX_BYTES}
        error={photoError}
        onUpload={async (file) => {
          setPhotoError(undefined);
          try {
            await uploadPhoto.mutateAsync(file);
            notify.success('Foto atualizada');
          } catch (error) {
            setPhotoError(errorMessage(error));
            throw error;
          }
        }}
        onRemove={async () => {
          setPhotoError(undefined);
          try {
            await removePhoto.mutateAsync();
            notify.success('Foto removida');
          } catch (error) {
            setPhotoError(errorMessage(error));
            throw error;
          }
        }}
      />

      <form noValidate onSubmit={(event) => void onSubmit(event)} className="mt-6 flex flex-col gap-4">
        {formError ? <InlineAlert>{formError}</InlineAlert> : null}
        <Field label="Nome" error={errors.name?.message} required>
          <Input autoComplete="name" {...form.register('name')} />
        </Field>
        <Field
          label="E-mail"
          hint="É com ele que você entra no Octopus."
          error={errors.email?.message}
          required
        >
          <Input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} {...form.register('email')} />
        </Field>
        {emailChanged ? (
          <Field
            label="Senha atual"
            hint="Necessária para confirmar a troca de e-mail."
            error={errors.currentPassword?.message}
            required
          >
            <PasswordInput autoComplete="current-password" {...form.register('currentPassword')} />
          </Field>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" loading={update.isPending} disabled={!isDirty}>
            Salvar alterações
          </Button>
          {isDirty ? (
            <Button variant="ghost" disabled={update.isPending} onClick={() => resetTo()}>
              Desfazer
            </Button>
          ) : null}
        </div>
      </form>

      <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-line pt-5 sm:grid-cols-3">
        <div>
          <dt className="micro-meta text-fg-secondary">Perfil</dt>
          <dd className="card-label text-fg">{ROLE_LABELS[current.role]}</dd>
        </div>
        <div>
          <dt className="micro-meta text-fg-secondary">Área de trabalho</dt>
          <dd className="card-label text-fg">{current.workspace.name}</dd>
        </div>
        {account.data ? (
          <div className="max-sm:col-span-2">
            <dt className="micro-meta text-fg-secondary">Último acesso</dt>
            <dd className="card-label text-fg">
              {account.data.lastLoginAt ? formatRelativeDateTime(account.data.lastLoginAt) : 'Este é o primeiro'}
            </dd>
          </div>
        ) : null}
      </dl>
    </Card>
  );
}
