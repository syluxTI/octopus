import { zodResolver } from '@hookform/resolvers/zod';
import {
  createUserRequestSchema,
  emailSchema,
  idSchema,
  personNameSchema,
  resetUserPasswordRequestSchema,
  ROLE_LABELS,
  ROLES,
  roleSchema,
  updateUserRequestSchema,
  type CreateUserRequest,
  type ResetUserPasswordRequest,
  type UpdateUserRequest,
  type User,
  type Workspace,
} from '@octopus/shared';
import { useId, useState } from 'react';
import { Controller, useForm, type Control, type FieldErrors, type UseFormRegister } from 'react-hook-form';
import { z } from 'zod';
import {
  Button,
  Dialog,
  Field,
  InlineAlert,
  Input,
  notify,
  PasswordInput,
  Select,
  SidePanel,
} from '@/design-system';
import { PASSWORD_HINT } from '@/features/auth/password-form';
import { applyApiError } from '@/lib/form-errors';
import { useCreateUser, useResetUserPassword, useUpdateUser } from '../queries';

const ROLE_OPTIONS = ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] }));

function workspaceOptions(workspaces: readonly Workspace[], keepId?: string) {
  // Áreas inativas não recebem usuários novos; a área atual do usuário editado continua na lista.
  return workspaces
    .filter((workspace) => workspace.active || workspace.id === keepId)
    .map((workspace) => ({
      value: workspace.id,
      label: workspace.active ? workspace.name : `${workspace.name} (inativa)`,
    }));
}

interface IdentityValues {
  name: string;
  email: string;
  role: (typeof ROLES)[number];
  workspaceId: string;
}

/** Campos comuns a criar e editar: nome, e-mail, perfil e área de trabalho. */
function IdentityFields<T extends IdentityValues>({
  register,
  control,
  errors,
  workspaces,
  keepWorkspaceId,
}: {
  register: UseFormRegister<T>;
  control: Control<T>;
  errors: FieldErrors<T>;
  workspaces: readonly Workspace[];
  keepWorkspaceId?: string;
}) {
  // Os formulários de criar e editar compartilham estes quatro campos.
  const reg = register as unknown as UseFormRegister<IdentityValues>;
  const ctl = control as unknown as Control<IdentityValues>;
  const err = errors as FieldErrors<IdentityValues>;
  return (
    <>
      <Field label="Nome" error={err.name?.message} required>
        <Input autoComplete="off" {...reg('name')} />
      </Field>
      <Field label="E-mail" error={err.email?.message} required>
        <Input type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} {...reg('email')} />
      </Field>
      <Field
        label="Perfil"
        hint="Administrador gerencia usuários e enxerga todas as áreas. Cliente só enxerga a própria área."
        error={err.role?.message}
        required
      >
        <Controller
          control={ctl}
          name="role"
          render={({ field }) => <Select value={field.value} onValueChange={field.onChange} options={ROLE_OPTIONS} />}
        />
      </Field>
      <Field label="Área de trabalho" error={err.workspaceId?.message} required>
        <Controller
          control={ctl}
          name="workspaceId"
          render={({ field }) => (
            <Select
              value={field.value || undefined}
              onValueChange={field.onChange}
              options={workspaceOptions(workspaces, keepWorkspaceId)}
              placeholder="Escolha a área"
            />
          )}
        />
      </Field>
    </>
  );
}

// ── Criar ────────────────────────────────────────────────────────────────────
const CREATE_FIELDS = ['name', 'email', 'role', 'workspaceId', 'initialPassword'] as const;

export interface CreateUserPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: readonly Workspace[];
  /** Área sugerida (a que o Admin está operando). */
  defaultWorkspaceId?: string;
}

/**
 * POST /users — a senha inicial é definida aqui e o usuário é obrigado a trocá-la no primeiro acesso. O formulário
 * só existe com o painel aberto: cada abertura começa em branco, na área em que o Admin está operando AGORA.
 */
export function CreateUserPanel({ open, onOpenChange, workspaces, defaultWorkspaceId }: CreateUserPanelProps) {
  const formId = useId();
  const create = useCreateUser();
  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Novo usuário"
      description="Você define a senha inicial. No primeiro acesso, a pessoa é obrigada a trocá-la."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={create.isPending}>
            Cancelar
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={create.isPending}>
            Criar usuário
          </Button>
        </>
      }
    >
      <CreateUserForm
        formId={formId}
        create={create}
        workspaces={workspaces}
        defaultWorkspaceId={defaultWorkspaceId ?? ''}
        onDone={() => onOpenChange(false)}
      />
    </SidePanel>
  );
}

interface CreateUserFormProps {
  formId: string;
  create: ReturnType<typeof useCreateUser>;
  workspaces: readonly Workspace[];
  defaultWorkspaceId: string;
  onDone: () => void;
}

function CreateUserForm({ formId, create, workspaces, defaultWorkspaceId, onDone }: CreateUserFormProps) {
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<CreateUserRequest>({
    resolver: zodResolver(createUserRequestSchema),
    defaultValues: { name: '', email: '', role: 'CLIENT', workspaceId: defaultWorkspaceId, initialPassword: '' },
  });

  const onSubmit = form.handleSubmit((values) => {
    setFormError(null);
    create.mutate(values, {
      onSuccess: (user) => {
        notify.success('Usuário criado', `${user.name} troca a senha no primeiro acesso.`);
        onDone();
      },
      onError: (error) =>
        setFormError(
          applyApiError(error, form.setError, CREATE_FIELDS, {
            EMAIL_IN_USE: 'email',
            WEAK_PASSWORD: 'initialPassword',
            WORKSPACE_INACTIVE: 'workspaceId',
          }),
        ),
    });
  });

  return (
    <form id={formId} noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <IdentityFields
        register={form.register}
        control={form.control}
        errors={form.formState.errors}
        workspaces={workspaces}
      />
      <Field
        label="Senha inicial"
        hint={PASSWORD_HINT}
        error={form.formState.errors.initialPassword?.message}
        required
      >
        <PasswordInput autoComplete="new-password" {...form.register('initialPassword')} />
      </Field>
    </form>
  );
}

// ── Editar ───────────────────────────────────────────────────────────────────
/** Campos da tela; o pedido enviado (só o que mudou) é validado por `updateUserRequestSchema`. */
const editFormSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  role: roleSchema,
  workspaceId: idSchema,
});
type EditFormValues = z.infer<typeof editFormSchema>;
const EDIT_FIELDS = ['name', 'email', 'role', 'workspaceId'] as const;

export interface EditUserPanelProps {
  /** Usuário em edição; `null` fecha o painel. */
  user: User | null;
  onClose: () => void;
  workspaces: readonly Workspace[];
}

/** PATCH /users/:id — nome, e-mail, perfil e área. */
export function EditUserPanel({ user, onClose, workspaces }: EditUserPanelProps) {
  return (
    <SidePanel
      open={user !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title="Editar usuário"
      description={user ? user.email : undefined}
    >
      {user ? <EditUserForm key={user.id} user={user} onClose={onClose} workspaces={workspaces} /> : null}
    </SidePanel>
  );
}

function EditUserForm({ user, onClose, workspaces }: { user: User; onClose: () => void; workspaces: readonly Workspace[] }) {
  const update = useUpdateUser();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<EditFormValues>({
    resolver: zodResolver(editFormSchema),
    defaultValues: { name: user.name, email: user.email, role: user.role, workspaceId: user.workspace.id },
  });

  const onSubmit = form.handleSubmit((values) => {
    setFormError(null);
    const changes: UpdateUserRequest = {};
    if (values.name !== user.name) changes.name = values.name;
    if (values.email !== user.email.toLowerCase()) changes.email = values.email;
    if (values.role !== user.role) changes.role = values.role;
    if (values.workspaceId !== user.workspace.id) changes.workspaceId = values.workspaceId;
    const request = updateUserRequestSchema.safeParse(changes);
    if (!request.success) {
      setFormError('Nada foi alterado.');
      return;
    }
    update.mutate(
      { id: user.id, ...request.data },
      {
        onSuccess: (saved) => {
          notify.success('Usuário atualizado', saved.name);
          onClose();
        },
        onError: (error) =>
          setFormError(
            applyApiError(error, form.setError, EDIT_FIELDS, {
              EMAIL_IN_USE: 'email',
              LAST_ADMIN: 'role',
              SELF_ACTION_FORBIDDEN: 'role',
              WORKSPACE_INACTIVE: 'workspaceId',
            }),
          ),
      },
    );
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <IdentityFields
        register={form.register}
        control={form.control}
        errors={form.formState.errors}
        workspaces={workspaces}
        keepWorkspaceId={user.workspace.id}
      />
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={update.isPending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" loading={update.isPending}>
          Salvar
        </Button>
      </div>
    </form>
  );
}

// ── Redefinir senha ──────────────────────────────────────────────────────────
export interface ResetPasswordDialogProps {
  /** Usuário que terá a senha redefinida; `null` fecha o diálogo. */
  user: User | null;
  onClose: () => void;
}

/** POST /users/:id/password — nova senha inicial; as sessões da pessoa são encerradas. */
export function ResetPasswordDialog({ user, onClose }: ResetPasswordDialogProps) {
  return (
    <Dialog
      open={user !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="sm"
      title="Redefinir senha"
      description={
        user
          ? `Defina uma nova senha inicial para ${user.name}. As sessões abertas dessa pessoa são encerradas e ela troca a senha ao entrar.`
          : undefined
      }
    >
      {user ? <ResetPasswordForm key={user.id} user={user} onClose={onClose} /> : null}
    </Dialog>
  );
}

function ResetPasswordForm({ user, onClose }: { user: User; onClose: () => void }) {
  const reset = useResetUserPassword();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<ResetUserPasswordRequest>({
    resolver: zodResolver(resetUserPasswordRequestSchema),
    defaultValues: { initialPassword: '' },
  });

  const onSubmit = form.handleSubmit((values) => {
    setFormError(null);
    reset.mutate(
      { id: user.id, ...values },
      {
        onSuccess: () => {
          notify.success('Senha redefinida', `${user.name} troca a senha no próximo acesso.`);
          onClose();
        },
        onError: (error) =>
          setFormError(
            applyApiError(error, form.setError, ['initialPassword'], { WEAK_PASSWORD: 'initialPassword' }),
          ),
      },
    );
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <Field
        label="Nova senha inicial"
        hint={PASSWORD_HINT}
        error={form.formState.errors.initialPassword?.message}
        required
      >
        <PasswordInput autoComplete="new-password" {...form.register('initialPassword')} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={reset.isPending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" loading={reset.isPending}>
          Redefinir senha
        </Button>
      </div>
    </form>
  );
}
