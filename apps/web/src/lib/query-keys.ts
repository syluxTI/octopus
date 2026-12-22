import type { QueryParams } from './api';

/**
 * Chaves do TanStack Query, por domínio. O 1º elemento da chave é o DOMÍNIO — é por ele que o tempo real
 * invalida as consultas (lib/realtime-invalidation.ts). Toda fatia nova usa uma destas raízes:
 *
 *   session · config · me · users · workspaces            (Onda 1)
 *   integrations                                           (Configurações → Integrações, só ADMIN)
 *   blocks · connections · profiles                        (Conexões)
 *   media · publications                                   (Publicar e Biblioteca)
 *   dashboard                                              (Dashboard)
 *   comments                                               (Comentários e as preferências deles)
 *   legal                                                  (páginas públicas: Privacidade, Termos, Exclusão)
 *
 * Invalidar `queryKeys.<domínio>.all` derruba tudo do domínio.
 */
export const QUERY_DOMAINS = {
  session: 'session',
  config: 'config',
  me: 'me',
  users: 'users',
  workspaces: 'workspaces',
  integrations: 'integrations',
  blocks: 'blocks',
  connections: 'connections',
  profiles: 'profiles',
  media: 'media',
  publications: 'publications',
  dashboard: 'dashboard',
  comments: 'comments',
  legal: 'legal',
} as const;
export type QueryDomain = (typeof QUERY_DOMAINS)[keyof typeof QUERY_DOMAINS];

/** Domínios que não dependem da área de trabalho ativa (não são recarregados ao trocar de área). */
export const WORKSPACE_INDEPENDENT_DOMAINS: readonly QueryDomain[] = [
  'session',
  'config',
  'me',
  'users',
  'workspaces',
  'integrations',
  'legal',
];

export const queryKeys = {
  session: () => ['session'] as const,
  config: () => ['config'] as const,
  me: {
    all: ['me'] as const,
    account: () => ['me', 'account'] as const,
  },
  users: {
    all: ['users'] as const,
    list: (params?: QueryParams) => ['users', 'list', params ?? {}] as const,
    detail: (id: string) => ['users', 'detail', id] as const,
  },
  workspaces: {
    all: ['workspaces'] as const,
    list: () => ['workspaces', 'list'] as const,
  },
  integrations: {
    all: ['integrations'] as const,
    overview: () => ['integrations', 'overview'] as const,
  },
  blocks: {
    all: ['blocks'] as const,
    list: (params?: QueryParams) => ['blocks', 'list', params ?? {}] as const,
    detail: (id: string) => ['blocks', 'detail', id] as const,
  },
  connections: {
    all: ['connections'] as const,
    detail: (id: string) => ['connections', 'detail', id] as const,
    facebookPages: (id: string) => ['connections', 'facebook-pages', id] as const,
  },
  profiles: {
    all: ['profiles'] as const,
    list: (params?: QueryParams) => ['profiles', 'list', params ?? {}] as const,
  },
  media: {
    all: ['media'] as const,
    list: (params?: QueryParams) => ['media', 'list', params ?? {}] as const,
    detail: (id: string) => ['media', 'detail', id] as const,
  },
  publications: {
    all: ['publications'] as const,
    list: (params?: QueryParams) => ['publications', 'list', params ?? {}] as const,
    detail: (id: string) => ['publications', 'detail', id] as const,
    /** Lote recém-enviado (GET /publications/batches/:batchId). */
    batch: (batchId: string) => ['publications', 'batch', batchId] as const,
  },
  dashboard: {
    all: ['dashboard'] as const,
    summary: (params?: QueryParams) => ['dashboard', 'summary', params ?? {}] as const,
    timeseries: (params?: QueryParams) => ['dashboard', 'timeseries', params ?? {}] as const,
    topVideos: (params?: QueryParams) => ['dashboard', 'top-videos', params ?? {}] as const,
  },
  comments: {
    all: ['comments'] as const,
    list: (params?: QueryParams) => ['comments', 'list', params ?? {}] as const,
    /** Contagem por situação: alimenta o selo do menu. */
    summary: () => ['comments', 'summary'] as const,
    settings: () => ['comments', 'settings'] as const,
  },
  /** GET /public/legal — sem sessão. */
  legal: () => ['legal'] as const,
} as const;
