import type { Role, SessionResponse } from '@octopus/shared';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { appRoutes } from '@/app/routes';
import { Toaster } from '@/design-system';
import { setSession } from '@/features/auth/session';
import { createQueryClient } from '@/lib/query-client';
import { sessionFixture } from './fixtures';

export interface RenderOptions {
  /** Rota inicial (padrão "/"). */
  route?: string;
  /**
   * Sessão já no cache: um perfil, uma sessão completa ou null (sem sessão). Omitida = a tela consulta
   * GET /auth/session (por padrão o servidor de teste responde 401).
   */
  session?: Role | SessionResponse | null;
  queryClient?: QueryClient;
}

export interface RenderedApp extends RenderResult {
  queryClient: QueryClient;
  router: ReturnType<typeof createMemoryRouter>;
}

/** QueryClient do app, sem repetições nem coleta de lixo durante o teste. */
export function createTestQueryClient(): QueryClient {
  const client = createQueryClient();
  client.setDefaultOptions({
    queries: { retry: false, gcTime: Infinity, staleTime: 30_000 },
    mutations: { retry: false },
  });
  return client;
}

function mount(routes: RouteObject[], options: RenderOptions): RenderedApp {
  const queryClient = options.queryClient ?? createTestQueryClient();
  if (options.session !== undefined) {
    setSession(queryClient, typeof options.session === 'string' ? sessionFixture(options.session) : options.session);
  }
  const router = createMemoryRouter(routes, { initialEntries: [options.route ?? '/'] });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  );
  return { ...result, queryClient, router };
}

/** Renderiza UM elemento com QueryClient novo e roteador em memória (rota "*"). */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}): RenderedApp {
  return mount([{ path: '*', element: ui }], options);
}

/** Renderiza o APP COMPLETO (rotas reais, guardas e casca) numa rota inicial. */
export function renderApp(options: RenderOptions = {}): RenderedApp {
  return mount(appRoutes, options);
}
