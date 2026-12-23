import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { Button, EmptyState, Spinner } from '@/design-system';
import { AuthenticatedSessionContext, useSession, wasSignedOut } from '@/features/auth/session';
import { isDevelopment } from '@/lib/env';
import { HOME_PATH, loginPathWithNext, PATHS } from './paths';

function FullScreen({ children }: { children: ReactNode }) {
  return <div className="grid min-h-dvh place-items-center p-page">{children}</div>;
}

/** Tela de espera do primeiro carregamento (pacote da página e sessão). */
export function BootScreen() {
  return (
    <FullScreen>
      <Spinner size="lg" label="Carregando o Octopus" />
    </FullScreen>
  );
}

/** Espera da sessão e falha ao consultá-la (rede fora): comuns a todos os guardas. */
function SessionGate({ children }: { children: (ready: NonNullable<ReturnType<typeof useSession>>) => ReactNode }) {
  const session = useSession();
  if (session.isLoading) return <BootScreen />;
  if (session.isError) {
    return (
      <FullScreen>
        <EmptyState
          as="h2"
          title="Não foi possível verificar sua sessão"
          description="Confira sua conexão e tente de novo."
          action={
            <Button variant="primary" onClick={session.refetch}>
              Tentar de novo
            </Button>
          }
        />
      </FullScreen>
    );
  }
  return <>{children(session)}</>;
}

/**
 * Guarda das rotas autenticadas:
 *  - sem sessão → /login guardando o destino em ?next= (exceto depois de "Sair");
 *  - senha definida pelo Admin ainda não trocada → /trocar-senha (nenhuma outra tela abre);
 *  - senha já trocada → /trocar-senha não abre mais.
 * A API continua sendo quem autoriza de fato.
 */
export function RequireSession() {
  const location = useLocation();
  return (
    <SessionGate>
      {({ session, user }) => {
        if (!session || !user) {
          const to = wasSignedOut() ? PATHS.login : loginPathWithNext(location.pathname, location.search);
          return <Navigate to={to} replace />;
        }
        if (user.mustChangePassword && location.pathname !== PATHS.changePassword) {
          return <Navigate to={PATHS.changePassword} replace />;
        }
        if (!user.mustChangePassword && location.pathname === PATHS.changePassword) {
          return <Navigate to={HOME_PATH} replace />;
        }
        return (
          <AuthenticatedSessionContext.Provider value={session}>
            <Outlet />
          </AuthenticatedSessionContext.Provider>
        );
      }}
    </SessionGate>
  );
}

/** Só ADMIN (Usuários e Áreas de trabalho). CLIENT volta para as próprias Configurações. */
export function RequireAdmin({ fallback = PATHS.settings }: { fallback?: string }) {
  const { isAdmin } = useSession();
  if (!isAdmin) return <Navigate to={fallback} replace />;
  return <Outlet />;
}

/**
 * Vitrine do design system: aberta em desenvolvimento (sem login, para aprovar o visual mesmo sem a API);
 * no pacote de produção, só para ADMIN autenticado.
 */
export function RequireDevOrAdmin() {
  const location = useLocation();
  if (isDevelopment()) return <Outlet />;
  return (
    <SessionGate>
      {({ user, isAdmin }) => {
        if (!user) return <Navigate to={loginPathWithNext(location.pathname, location.search)} replace />;
        if (user.mustChangePassword) return <Navigate to={PATHS.changePassword} replace />;
        if (!isAdmin) return <Navigate to={HOME_PATH} replace />;
        return <Outlet />;
      }}
    </SessionGate>
  );
}
