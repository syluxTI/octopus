import { FlaskConical, LogOut, Menu as MenuIcon, Palette, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import {
  AppHeader,
  AtmosphericBackground,
  Avatar,
  cn,
  IconButton,
  Logo,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  notify,
  PillNav,
  Select,
  SidePanel,
  type PillNavItem,
} from '@/design-system';
import { useCurrentUser, useLogout, useSession, useSwitchWorkspace } from '@/features/auth/session';
import { useDraftUnloadGuard } from '@/features/publish/draft-guard';
import { useWorkspaces } from '@/features/settings/queries';
import { errorMessage } from '@/lib/api';
import { isDevelopment } from '@/lib/env';
import { RealtimeProvider } from '@/lib/RealtimeProvider';
import { useAppConfig } from '@/lib/use-app-config';
import { ROLE_LABELS, type WorkspaceRef } from '@octopus/shared';
import { useCommentSummary } from '@/features/comments/queries';
import { MAIN_NAV, pendingCommentsText } from './nav-config';
import { NavCount } from './NavCount';
import { HOME_PATH, PATHS } from './paths';

/**
 * Comentários esperando uma decisão na área ativa (GET /comments/summary). A contagem se atualiza sozinha pelo
 * evento `comment.updated` (a consulta fica sob a raiz `comments`).
 */
function usePendingComments(): number {
  return useCommentSummary().data?.pending ?? 0;
}

/**
 * ADMIN: escolhe a área de trabalho em que opera (lista de GET /workspaces). A área ativa vem da casca, e não de uma
 * leitura própria da sessão: o nome mostrado aqui e a página aberta mudam sempre na mesma renderização.
 */
function WorkspaceSwitcher({ activeWorkspace, className }: { activeWorkspace: WorkspaceRef | null; className?: string }) {
  const user = useCurrentUser();
  const workspaces = useWorkspaces();
  const switchWorkspace = useSwitchWorkspace();
  if (!activeWorkspace) return null;

  const known = workspaces.data ?? [];
  // Enquanto a lista carrega (ou se falhar), a área ativa continua aparecendo.
  const options = (known.some((item) => item.id === activeWorkspace.id) ? known : [activeWorkspace, ...known]).map(
    (item) => ({
      value: item.id,
      label: 'active' in item && !item.active ? `${item.name} (inativa)` : item.name,
    }),
  );

  const onChange = (workspaceId: string) => {
    if (workspaceId === activeWorkspace.id) return;
    switchWorkspace.mutate(workspaceId, {
      onSuccess: (session) =>
        notify.success(
          `Área de trabalho: ${session.activeWorkspace.name}`,
          session.activeWorkspace.id === user.workspace.id ? undefined : 'Tudo o que você fizer vale para esta área.',
        ),
      onError: (error) => notify.error('Não foi possível trocar de área', errorMessage(error)),
    });
  };

  return (
    <Select
      size="sm"
      aria-label="Área de trabalho"
      value={activeWorkspace.id}
      onValueChange={onChange}
      options={options}
      disabled={switchWorkspace.isPending}
      className={cn('max-w-44', className)}
    />
  );
}

/** Aviso fixo e discreto enquanto o provedor de simulação está ligado (GET /config → simulation). */
function SimulationNotice() {
  const config = useAppConfig();
  if (!config.data?.simulation) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-(--z-notice) flex justify-center px-page">
      <p
        role="status"
        data-surface="dark"
        className="micro-meta pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-pill bg-dark px-3.5 py-2 text-white shadow-float"
      >
        <FlaskConical aria-hidden="true" className="size-3.5 shrink-0 stroke-[1.5]" />
        <span>
          <strong className="font-semibold">Modo de simulação.</strong> Nada é publicado nas redes de verdade.
        </span>
      </p>
    </div>
  );
}

function canSeeDesignSystem(isAdmin: boolean): boolean {
  return isAdmin || isDevelopment();
}

/** Menu do perfil: quem está logado, Minha conta e Sair. */
function ProfileMenu() {
  const user = useCurrentUser();
  const { isAdmin } = useSession();
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`Perfil de ${user.name}`}
          className="touch-target rounded-pill transition-opacity duration-(--duration-fast) hover:opacity-85"
        >
          <Avatar name={user.name} src={user.photoUrl} decorative />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel className="flex flex-col gap-0.5">
          <span className="card-label truncate text-fg">{user.name}</span>
          <span className="truncate">{user.email}</span>
          <span>{ROLE_LABELS[user.role]}</span>
        </MenuLabel>
        <MenuSeparator />
        <MenuItem onSelect={() => void navigate(PATHS.settings)}>
          <UserRound aria-hidden="true" />
          Minha conta
        </MenuItem>
        {canSeeDesignSystem(isAdmin) ? (
          <MenuItem onSelect={() => void navigate(PATHS.designSystem)}>
            <Palette aria-hidden="true" />
            Design system
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem disabled={logout.isPending} onSelect={() => logout.mutate()}>
          <LogOut aria-hidden="true" />
          Sair
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

interface NavDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAdmin: boolean;
  activeWorkspace: WorkspaceRef | null;
  pendingComments: number;
}

/** Menu lateral (botão circular do cabeçalho): as abas em lista e, no celular, a troca de área. */
function NavDrawer({ open, onOpenChange, isAdmin, activeWorkspace, pendingComments }: NavDrawerProps) {
  const close = () => onOpenChange(false);
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'body-text flex min-h-11 items-center gap-3 rounded-pill px-4 transition-colors duration-(--duration-fast) [&_svg]:size-4 [&_svg]:stroke-[1.5]',
      isActive ? 'bg-action text-on-action' : 'text-fg hover:bg-hover',
    );
  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      side="left"
      title="Menu"
      description={activeWorkspace ? `Área de trabalho: ${activeWorkspace.name}` : undefined}
    >
      <nav aria-label="Menu principal">
        <ul className="flex list-none flex-col gap-1">
          {MAIN_NAV.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} onClick={close} className={linkClass}>
                <span aria-hidden="true" className="contents">
                  {item.icon}
                </span>
                {item.label}
                {item.to === PATHS.comments && pendingComments > 0 ? (
                  <>
                    <span aria-hidden="true" className="contents">
                      <NavCount count={pendingComments} className="ml-auto" />
                    </span>
                    <span className="sr-only">: {pendingCommentsText(pendingComments)}</span>
                  </>
                ) : null}
              </NavLink>
            </li>
          ))}
          {canSeeDesignSystem(isAdmin) ? (
            <li className="mt-3 border-t border-line pt-3">
              <NavLink to={PATHS.designSystem} onClick={close} className={linkClass}>
                <Palette aria-hidden="true" />
                Design system
              </NavLink>
            </li>
          ) : null}
        </ul>
      </nav>
      {isAdmin ? (
        <div className="mt-6 flex flex-col gap-2 sm:hidden">
          <p className="micro-meta text-fg-secondary">Operar na área</p>
          <WorkspaceSwitcher activeWorkspace={activeWorkspace} className="max-w-none" />
        </div>
      ) : null}
    </SidePanel>
  );
}

/**
 * Casca autenticada: cabeçalho de três zonas (menu + logotipo · abas em pílulas · área de trabalho e
 * perfil), conteúdo da aba e a conexão de tempo real da área ativa. No celular as abas viram barra rolável.
 */
export function AppShell() {
  const { activeWorkspace } = useSession();
  return (
    <RealtimeProvider enabled workspaceId={activeWorkspace?.id}>
      <ShellContent />
    </RealtimeProvider>
  );
}

/** O conteúdo da casca, já dentro do tempo real (a contagem do selo sabe se os eventos estão chegando). */
function ShellContent() {
  const { isAdmin, activeWorkspace } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingComments = usePendingComments();
  // O selo entra junto do ícone da aba (a pílula o mostra depois do rótulo); o texto falado fica no aviso abaixo.
  const navItems = useMemo<readonly PillNavItem[]>(
    () =>
      pendingComments > 0
        ? MAIN_NAV.map((item) =>
            item.to === PATHS.comments
              ? {
                  ...item,
                  icon: (
                    <>
                      {item.icon}
                      <NavCount count={pendingComments} />
                    </>
                  ),
                }
              : item,
          )
        : MAIN_NAV,
    [pendingComments],
  );
  // Vale em qualquer aba: o rascunho de Publicar continua na memória enquanto a pessoa navega pelo sistema.
  useDraftUnloadGuard();
  return (
    <>
      <AtmosphericBackground />
      <a
        href="#conteudo"
        className="card-label sr-only rounded-pill bg-action px-4 py-2 text-on-action focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-(--z-toast)"
      >
        Pular para o conteúdo
      </a>
      <AppHeader
        brand={
          <>
            <IconButton label="Abrir menu" icon={<MenuIcon />} onClick={() => setMenuOpen(true)} />
            <Link to={HOME_PATH} className="rounded-pill" aria-label="Octopus: ir para o início">
              <Logo />
            </Link>
          </>
        }
        nav={<PillNav items={navItems} label="Abas do sistema" scrollable className="max-lg:px-page" />}
        utilities={
          <>
            {isAdmin ? <WorkspaceSwitcher activeWorkspace={activeWorkspace} className="max-sm:hidden" /> : null}
            <ProfileMenu />
          </>
        }
      />
      <main id="conteudo" tabIndex={-1} className="mx-auto w-full max-w-shell px-page pb-24 pt-3 outline-none">
        {/* A página aberta remonta ao trocar de área: nenhum dado, seleção ou formulário da área anterior continua na
            tela (o cache dela é descartado em features/auth/session.ts). */}
        <Outlet key={activeWorkspace?.id ?? 'sem-area'} />
      </main>
      <SimulationNotice />
      {/* A contagem do selo, para leitores de tela (o selo dentro da aba é só visual). */}
      <p role="status" data-part="pending-comments" className="sr-only">
        {pendingComments > 0 ? pendingCommentsText(pendingComments) : ''}
      </p>
      <NavDrawer
        open={menuOpen}
        onOpenChange={setMenuOpen}
        isAdmin={isAdmin}
        activeWorkspace={activeWorkspace}
        pendingComments={pendingComments}
      />
    </>
  );
}
