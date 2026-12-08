import { Outlet } from 'react-router';
import { PATHS } from '@/app/paths';
import { PillNav, type PillNavItem } from '@/design-system';
import { useSession } from '@/features/auth/session';

const ADMIN_SECTIONS: readonly PillNavItem[] = [
  { to: PATHS.settings, label: 'Minha conta', end: true },
  { to: PATHS.settingsUsers, label: 'Usuários' },
  { to: PATHS.settingsWorkspaces, label: 'Áreas de trabalho' },
  { to: PATHS.settingsIntegrations, label: 'Integrações' },
];

/** /configuracoes — título da aba e, para o ADMIN, as seções em pílulas (Minha conta, Usuários, Áreas, Integrações). */
export default function SettingsLayout() {
  const { isAdmin } = useSession();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="page-title text-fg">Configurações</h1>
        {isAdmin ? <PillNav size="sm" label="Seções das configurações" items={ADMIN_SECTIONS} scrollable /> : null}
      </div>
      <Outlet />
    </div>
  );
}
