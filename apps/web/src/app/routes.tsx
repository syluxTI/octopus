import type { ComponentType } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { AppShell } from './AppShell';
import { ErrorPage, NotFoundPage } from './ErrorPage';
import { BootScreen, RequireAdmin, RequireDevOrAdmin, RequireSession } from './guards';
import { HOME_PATH, PUBLISH_BATCH_ROUTE } from './paths';
import { PublicLinksFrame } from './PublicLinksFrame';
import { RootLayout } from './RootLayout';

type PageModule = { default: ComponentType };

/** Carregamento sob demanda: cada página vira um arquivo separado no pacote. */
const page = (load: () => Promise<PageModule>): Pick<RouteObject, 'lazy'> => ({
  lazy: async () => ({ Component: (await load()).default }),
});

/**
 * Rotas do Octopus. Cada aba tem a sua pasta em src/features/<aba>/ e a onda dona substitui o arquivo da página
 * lá dentro; este arquivo, os caminhos (paths.ts), os guardas e a casca são da coordenação. A API é quem
 * autoriza de fato.
 */
export const appRoutes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement: <ErrorPage />,
    // Enquanto o pacote da primeira página carrega.
    hydrateFallbackElement: <BootScreen />,
    children: [
      { index: true, element: <Navigate to={HOME_PATH} replace /> },

      // ── pública ──
      // O login ganha o rodapé com os links das páginas públicas.
      {
        element: <PublicLinksFrame />,
        children: [{ path: 'login', ...page(() => import('@/features/auth/pages/LoginPage')) }],
      },
      // Exigidas pelas plataformas para aprovar os aplicativos: sem sessão, sem guarda e sem redirecionamento.
      { path: 'privacidade', ...page(() => import('@/features/legal/pages/PrivacyPage')) },
      { path: 'termos', ...page(() => import('@/features/legal/pages/TermsPage')) },
      { path: 'exclusao-de-dados', ...page(() => import('@/features/legal/pages/DataDeletionPage')) },

      // ── autenticada, fora da casca: troca de senha obrigatória ──
      {
        element: <RequireSession />,
        children: [
          { path: 'trocar-senha', ...page(() => import('@/features/auth/pages/ChangePasswordRequiredPage')) },
        ],
      },

      // ── casca com as abas ──
      {
        element: <RequireSession />,
        children: [
          {
            element: <AppShell />,
            children: [
              { path: 'dashboard', ...page(() => import('@/features/dashboard/pages/DashboardPage')) },
              { path: 'publicar', ...page(() => import('@/features/publish/pages/PublishPage')) },
              { path: PUBLISH_BATCH_ROUTE, ...page(() => import('@/features/publications/pages/BatchPage')) },
              { path: 'conexoes', ...page(() => import('@/features/connections/pages/ConnectionsPage')) },
              { path: 'biblioteca', ...page(() => import('@/features/library/pages/LibraryPage')) },
              { path: 'comentarios', ...page(() => import('@/features/comments/pages/CommentsPage')) },
              {
                path: 'configuracoes',
                ...page(() => import('@/features/settings/pages/SettingsLayout')),
                children: [
                  { index: true, ...page(() => import('@/features/settings/pages/AccountPage')) },
                  {
                    element: <RequireAdmin />,
                    children: [
                      { path: 'usuarios', ...page(() => import('@/features/settings/pages/UsersPage')) },
                      { path: 'areas', ...page(() => import('@/features/settings/pages/WorkspacesPage')) },
                      {
                        path: 'integracoes',
                        ...page(() => import('@/features/settings/pages/IntegrationsPage')),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },

      // ── vitrine do design system: desenvolvimento ou ADMIN ──
      {
        element: <RequireDevOrAdmin />,
        children: [{ path: 'design-system', ...page(() => import('@/design-system/showcase/ShowcasePage')) }],
      },

      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
