import {
  DEFAULT_PAGE_SIZE,
  ROLE_LABELS,
  ROLES,
  USER_STATUS_LABELS,
  USER_STATUSES,
  type Role,
  type User,
  type UserStatus,
} from '@octopus/shared';
import { Ellipsis, KeyRound, Lock, LockOpen, Pencil, Plus, UserRoundSearch, Users } from 'lucide-react';
import { useId, useState } from 'react';
import {
  Avatar,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DataTable,
  EmptyState,
  formatRelativeDateTime,
  IconButton,
  InlineAlert,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  notify,
  Pagination,
  pluralize,
  SearchInput,
  Select,
  UserStatusPill,
  type DataTableColumn,
  type SelectOption,
} from '@/design-system';
import { useCurrentUser, useSession } from '@/features/auth/session';
import { errorMessage } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { CreateUserPanel, EditUserPanel, ResetPasswordDialog } from '../components/UserForms';
import { useSetUserBlocked, useUsers, useWorkspaces } from '../queries';

const ALL = 'ALL';
type Filter<T extends string> = T | typeof ALL;

const ROLE_FILTER: SelectOption<Filter<Role>>[] = [
  { value: ALL, label: 'Todos os perfis' },
  ...ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] })),
];
const STATUS_FILTER: SelectOption<Filter<UserStatus>>[] = [
  { value: ALL, label: 'Todas as situações' },
  ...USER_STATUSES.map((status) => ({ value: status, label: USER_STATUS_LABELS[status] })),
];

/** /configuracoes/usuarios — só ADMIN: lista com busca, filtros e paginação; criar, editar, bloquear, redefinir senha. */
export default function UsersPage() {
  const titleId = useId();
  const me = useCurrentUser();
  const { activeWorkspace } = useSession();
  const [search, setSearch] = useState('');
  const [workspaceId, setWorkspaceId] = useState<string>(ALL);
  const [role, setRole] = useState<Filter<Role>>(ALL);
  const [status, setStatus] = useState<Filter<UserStatus>>(ALL);
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  const workspaces = useWorkspaces();
  const users = useUsers({
    page,
    pageSize: DEFAULT_PAGE_SIZE,
    search: debouncedSearch,
    ...(workspaceId !== ALL ? { workspaceId } : {}),
    ...(role !== ALL ? { role } : {}),
    ...(status !== ALL ? { status } : {}),
  });

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const [blocking, setBlocking] = useState<{ user: User; blocked: boolean } | null>(null);
  const [blockError, setBlockError] = useState<string | undefined>(undefined);
  const setBlocked = useSetUserBlocked();

  const filtered = debouncedSearch !== '' || workspaceId !== ALL || role !== ALL || status !== ALL;
  const workspaceFilter = [
    { value: ALL, label: 'Todas as áreas' },
    ...(workspaces.data ?? []).map((workspace) => ({ value: workspace.id, label: workspace.name })),
  ];

  // Qualquer mudança de filtro volta para a primeira página.
  const onFilter = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  const confirmBlock = () => {
    if (!blocking) return;
    setBlockError(undefined);
    setBlocked.mutate(
      { id: blocking.user.id, blocked: blocking.blocked },
      {
        onSuccess: (user) => {
          notify.success(blocking.blocked ? 'Usuário bloqueado' : 'Usuário desbloqueado', user.name);
          setBlocking(null);
        },
        onError: (error) => setBlockError(errorMessage(error)),
      },
    );
  };

  const columns: DataTableColumn<User>[] = [
    {
      id: 'user',
      header: 'Usuário',
      primary: true,
      cell: (user) => (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={user.name} src={user.photoUrl} decorative />
          <div className="min-w-0">
            <p className="card-label truncate text-fg">
              {user.name}
              {user.id === me.id ? <span className="micro-meta ml-1.5 text-fg-secondary">(você)</span> : null}
            </p>
            <p className="micro-meta truncate text-fg-muted">{user.email}</p>
          </div>
        </div>
      ),
    },
    { id: 'role', header: 'Perfil', cell: (user) => ROLE_LABELS[user.role] },
    { id: 'workspace', header: 'Área', cell: (user) => user.workspace.name },
    {
      id: 'status',
      header: 'Situação',
      cell: (user) => (
        <div className="flex flex-col items-end gap-1 md:items-start">
          <UserStatusPill status={user.status} />
          {user.mustChangePassword ? <span className="micro-meta text-fg-muted">Troca de senha pendente</span> : null}
        </div>
      ),
    },
    {
      id: 'lastLogin',
      header: 'Último acesso',
      cell: (user) => (
        <span className="micro-meta tabular text-fg-muted">
          {user.lastLoginAt ? formatRelativeDateTime(user.lastLoginAt) : 'Nunca entrou'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: 'Ações',
      align: 'right',
      hideLabel: true,
      cell: (user) => (
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`Ações de ${user.name}`} icon={<Ellipsis />} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setEditing(user)}>
              <Pencil aria-hidden="true" />
              Editar
            </MenuItem>
            <MenuItem onSelect={() => setResetting(user)}>
              <KeyRound aria-hidden="true" />
              Redefinir senha
            </MenuItem>
            <MenuSeparator />
            {user.status === 'BLOCKED' ? (
              <MenuItem
                onSelect={() => {
                  setBlockError(undefined);
                  setBlocking({ user, blocked: false });
                }}
              >
                <LockOpen aria-hidden="true" />
                Desbloquear
              </MenuItem>
            ) : (
              <MenuItem
                tone="danger"
                disabled={user.id === me.id}
                onSelect={() => {
                  setBlockError(undefined);
                  setBlocking({ user, blocked: true });
                }}
              >
                <Lock aria-hidden="true" />
                Bloquear
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      ),
    },
  ];

  const data = users.data;
  return (
    <Card as="section" aria-labelledby={titleId}>
      <CardHeader
        titleId={titleId}
        title="Usuários"
        description={
          data ? `${pluralize(data.total, 'usuário', 'usuários')}${filtered ? ' com estes filtros' : ' no sistema'}.` : 'Quem pode entrar no Octopus.'
        }
        actions={
          <Button variant="primary" leftIcon={<Plus />} onClick={() => setCreating(true)}>
            Novo usuário
          </Button>
        }
      />

      <div role="search" aria-label="Filtrar usuários" className="mb-5 flex flex-wrap items-center gap-2">
        <SearchInput
          aria-label="Buscar por nome ou e-mail"
          placeholder="Buscar por nome ou e-mail"
          value={search}
          maxLength={120}
          onChange={(event) => onFilter(setSearch)(event.target.value)}
          className="w-full sm:max-w-80 sm:flex-1"
        />
        <Select size="sm" aria-label="Área de trabalho" value={workspaceId} onValueChange={onFilter(setWorkspaceId)} options={workspaceFilter} />
        <Select size="sm" aria-label="Perfil" value={role} onValueChange={onFilter(setRole)} options={ROLE_FILTER} />
        <Select size="sm" aria-label="Situação" value={status} onValueChange={onFilter(setStatus)} options={STATUS_FILTER} />
      </div>

      {users.isError ? (
        <InlineAlert title="Não foi possível carregar os usuários">
          {errorMessage(users.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void users.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : (
        <>
          <DataTable
            caption="Usuários do sistema"
            columns={columns}
            rows={data?.items ?? []}
            rowKey={(user) => user.id}
            loading={users.isPending}
            empty={
              filtered ? (
                <EmptyState
                  as="h3"
                  icon={<UserRoundSearch />}
                  title="Nenhum usuário encontrado"
                  description="Mude a busca ou os filtros."
                />
              ) : (
                <EmptyState as="h3" icon={<Users />} title="Nenhum usuário cadastrado" />
              )
            }
          />
          {data && data.total > 0 ? (
            <Pagination
              className="mt-5"
              label="Páginas de usuários"
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              pageSize={data.pageSize}
              onPageChange={setPage}
              disabled={users.isFetching}
            />
          ) : null}
        </>
      )}

      <CreateUserPanel
        open={creating}
        onOpenChange={setCreating}
        workspaces={workspaces.data ?? []}
        {...(activeWorkspace ? { defaultWorkspaceId: activeWorkspace.id } : {})}
      />
      <EditUserPanel user={editing} onClose={() => setEditing(null)} workspaces={workspaces.data ?? []} />
      <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />
      <ConfirmDialog
        open={blocking !== null}
        onOpenChange={(next) => (next ? undefined : setBlocking(null))}
        title={blocking?.blocked ? 'Bloquear usuário?' : 'Desbloquear usuário?'}
        description={
          blocking?.blocked
            ? `${blocking.user.name} sai do sistema na hora e não consegue mais entrar até ser desbloqueado.`
            : `${blocking?.user.name ?? ''} volta a poder entrar no Octopus.`
        }
        confirmLabel={blocking?.blocked ? 'Bloquear' : 'Desbloquear'}
        tone={blocking?.blocked ? 'danger' : 'default'}
        loading={setBlocked.isPending}
        error={blockError}
        onConfirm={confirmBlock}
      />
    </Card>
  );
}
