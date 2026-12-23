import { zodResolver } from '@hookform/resolvers/zod';
import { createWorkspaceRequestSchema, type CreateWorkspaceRequest, type Workspace } from '@octopus/shared';
import { Building2, Ellipsis, Pencil, Plus, Power, PowerOff } from 'lucide-react';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  formatDate,
  formatNumber,
  IconButton,
  InlineAlert,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  notify,
  pluralize,
  StatusPill,
  type DataTableColumn,
} from '@/design-system';
import { useCurrentUser } from '@/features/auth/session';
import { errorMessage } from '@/lib/api';
import { applyApiError } from '@/lib/form-errors';
import { useCreateWorkspace, useUpdateWorkspace, useWorkspaces } from '../queries';

type NameDialog = { mode: 'create' } | { mode: 'rename'; workspace: Workspace };

/** Criar (POST /workspaces) ou renomear (PATCH /workspaces/:id): um campo só, o nome. */
function WorkspaceNameForm({ target, onClose }: { target: NameDialog; onClose: () => void }) {
  const create = useCreateWorkspace();
  const update = useUpdateWorkspace();
  const pending = create.isPending || update.isPending;
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<CreateWorkspaceRequest>({
    resolver: zodResolver(createWorkspaceRequestSchema),
    defaultValues: { name: target.mode === 'rename' ? target.workspace.name : '' },
  });

  const onError = (error: unknown) =>
    setFormError(applyApiError(error, form.setError, ['name'], { CONFLICT: 'name' }));

  const onSubmit = form.handleSubmit(({ name }) => {
    setFormError(null);
    if (target.mode === 'create') {
      create.mutate(
        { name },
        {
          onSuccess: (workspace) => {
            notify.success('Área criada', workspace.name);
            onClose();
          },
          onError,
        },
      );
      return;
    }
    if (name === target.workspace.name) {
      onClose();
      return;
    }
    update.mutate(
      { id: target.workspace.id, name },
      {
        onSuccess: (workspace) => {
          notify.success('Área renomeada', workspace.name);
          onClose();
        },
        onError,
      },
    );
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <Field label="Nome da área" error={form.formState.errors.name?.message} required>
        <Input autoComplete="off" autoFocus {...form.register('name')} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" loading={pending}>
          {target.mode === 'create' ? 'Criar área' : 'Salvar'}
        </Button>
      </div>
    </form>
  );
}

/** /configuracoes/areas — só ADMIN: listar, criar, renomear e ativar/desativar áreas de trabalho. */
export default function WorkspacesPage() {
  const titleId = useId();
  const me = useCurrentUser();
  const workspaces = useWorkspaces();
  const update = useUpdateWorkspace();
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  const [toggling, setToggling] = useState<Workspace | null>(null);
  const [toggleError, setToggleError] = useState<string | undefined>(undefined);

  const confirmToggle = () => {
    if (!toggling) return;
    setToggleError(undefined);
    const active = !toggling.active;
    update.mutate(
      { id: toggling.id, active },
      {
        onSuccess: (workspace) => {
          notify.success(active ? 'Área ativada' : 'Área desativada', workspace.name);
          setToggling(null);
        },
        onError: (error) => setToggleError(errorMessage(error)),
      },
    );
  };

  const columns: DataTableColumn<Workspace>[] = [
    {
      id: 'name',
      header: 'Área',
      primary: true,
      cell: (workspace) => (
        <p className="card-label text-fg">
          {workspace.name}
          {workspace.id === me.workspace.id ? <span className="micro-meta ml-1.5 text-fg-secondary">(sua área)</span> : null}
        </p>
      ),
    },
    {
      id: 'status',
      header: 'Situação',
      cell: (workspace) => (
        <StatusPill tone={workspace.active ? 'success' : 'muted'}>{workspace.active ? 'Ativa' : 'Inativa'}</StatusPill>
      ),
    },
    {
      id: 'users',
      header: 'Usuários',
      align: 'right',
      cell: (workspace) => <span className="tabular">{formatNumber(workspace.userCount)}</span>,
    },
    {
      id: 'blocks',
      header: 'Blocos',
      align: 'right',
      cell: (workspace) => <span className="tabular">{formatNumber(workspace.blockCount)}</span>,
    },
    {
      id: 'createdAt',
      header: 'Criada em',
      cell: (workspace) => <span className="micro-meta tabular text-fg-muted">{formatDate(workspace.createdAt)}</span>,
    },
    {
      id: 'actions',
      header: 'Ações',
      align: 'right',
      hideLabel: true,
      cell: (workspace) => (
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`Ações de ${workspace.name}`} icon={<Ellipsis />} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setNameDialog({ mode: 'rename', workspace })}>
              <Pencil aria-hidden="true" />
              Renomear
            </MenuItem>
            <MenuItem
              tone={workspace.active ? 'danger' : 'default'}
              disabled={workspace.active && workspace.id === me.workspace.id}
              onSelect={() => {
                setToggleError(undefined);
                setToggling(workspace);
              }}
            >
              {workspace.active ? <PowerOff aria-hidden="true" /> : <Power aria-hidden="true" />}
              {workspace.active ? 'Desativar' : 'Ativar'}
            </MenuItem>
          </MenuContent>
        </Menu>
      ),
    },
  ];

  const items = workspaces.data ?? [];
  return (
    <Card as="section" aria-labelledby={titleId}>
      <CardHeader
        titleId={titleId}
        title="Áreas de trabalho"
        description={
          workspaces.data
            ? `${pluralize(items.length, 'área', 'áreas')}. Cada área tem os próprios blocos, conexões e publicações.`
            : 'Cada área tem os próprios blocos, conexões e publicações.'
        }
        actions={
          <Button variant="primary" leftIcon={<Plus />} onClick={() => setNameDialog({ mode: 'create' })}>
            Nova área
          </Button>
        }
      />

      {workspaces.isError ? (
        <InlineAlert title="Não foi possível carregar as áreas">
          {errorMessage(workspaces.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void workspaces.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : (
        <DataTable
          caption="Áreas de trabalho"
          columns={columns}
          rows={items}
          rowKey={(workspace) => workspace.id}
          loading={workspaces.isPending}
          empty={<EmptyState as="h3" icon={<Building2 />} title="Nenhuma área de trabalho" />}
        />
      )}

      <Dialog
        open={nameDialog !== null}
        onOpenChange={(next) => (next ? undefined : setNameDialog(null))}
        size="sm"
        title={nameDialog?.mode === 'rename' ? 'Renomear área' : 'Nova área de trabalho'}
        description={
          nameDialog?.mode === 'rename'
            ? undefined
            : 'Uma área separa os dados de um cliente: blocos, conexões, vídeos e resultados.'
        }
      >
        {nameDialog ? (
          <WorkspaceNameForm
            key={nameDialog.mode === 'rename' ? nameDialog.workspace.id : 'create'}
            target={nameDialog}
            onClose={() => setNameDialog(null)}
          />
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={toggling !== null}
        onOpenChange={(next) => (next ? undefined : setToggling(null))}
        title={toggling?.active ? 'Desativar área?' : 'Ativar área?'}
        description={
          toggling?.active
            ? `Os usuários de ${toggling.name} não conseguem mais entrar e as publicações agendadas dela ficam pausadas.`
            : `Os usuários de ${toggling?.name ?? ''} voltam a poder entrar e as publicações agendadas são retomadas.`
        }
        confirmLabel={toggling?.active ? 'Desativar' : 'Ativar'}
        tone={toggling?.active ? 'danger' : 'default'}
        loading={update.isPending}
        error={toggleError}
        onConfirm={confirmToggle}
      />
    </Card>
  );
}
