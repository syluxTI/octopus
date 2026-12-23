import {
  sessionResponseSchema,
  type ChangePasswordRequest,
  type LoginRequest,
  type SessionResponse,
  type SessionUser,
  type WorkspaceRef,
} from '@octopus/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { discardDraft } from '@/features/publish/draft-guard';
import { apiFetch, isApiError, setCsrfToken } from '@/lib/api';
import { queryKeys, WORKSPACE_INDEPENDENT_DOMAINS, type QueryDomain } from '@/lib/query-keys';
import { getSelectedWorkspaceId, setSelectedWorkspaceId } from '@/lib/workspace';

async function fetchSession(): Promise<SessionResponse> {
  return apiFetch('/auth/session', { schema: sessionResponseSchema, onUnauthorized: 'throw' });
}

function dependsOnWorkspace(queryKey: readonly unknown[]): boolean {
  return !WORKSPACE_INDEPENDENT_DOMAINS.includes(queryKey[0] as QueryDomain);
}

/**
 * A área ativa mudou: nada do que foi lido na área anterior continua em cache. As telas montadas não são
 * avisadas disto; quem as troca é a casca, que remonta a página aberta quando a área ativa muda (app/AppShell.tsx)
 * — e a página nova, sem cache, busca tudo de novo.
 */
function dropWorkspaceQueries(client: QueryClient): void {
  const filters = { predicate: (query: { queryKey: readonly unknown[] }) => dependsOnWorkspace(query.queryKey) };
  void client.cancelQueries(filters);
  client.removeQueries(filters);
}

/** Sessão atual, ou `null` quando não há sessão (o 401 de GET /auth/session não é erro). */
export const sessionQueryOptions = {
  queryKey: queryKeys.session(),
  queryFn: async ({ client }: { client: QueryClient }): Promise<SessionResponse | null> => {
    try {
      let session: SessionResponse;
      try {
        session = await fetchSession();
      } catch (error) {
        // A área escolhida pelo ADMIN deixou de valer (removida, desativada): volta para a própria área.
        const recoverable = isApiError(error) && error.status !== 401 && error.status < 500 && !error.isNetwork;
        if (!recoverable || !getSelectedWorkspaceId()) throw error;
        setSelectedWorkspaceId(null);
        session = await fetchSession();
      }
      // Só o ADMIN escolhe área; para CLIENT nenhuma escolha antiga pode sobrar.
      if (session.user.role !== 'ADMIN' && getSelectedWorkspaceId()) setSelectedWorkspaceId(null);
      // A releitura devolveu OUTRA área ativa (a escolhida deixou de valer, ou a pessoa foi movida de área).
      const previous = client.getQueryData<SessionResponse | null>(queryKeys.session());
      if (previous && previous.activeWorkspace.id !== session.activeWorkspace.id) dropWorkspaceQueries(client);
      setCsrfToken(session.csrfToken);
      return session;
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        setCsrfToken(null);
        return null;
      }
      throw error;
    }
  },
  staleTime: 5 * 60_000,
  retry: false,
  refetchOnWindowFocus: true,
} as const;

/** "Sair" explícito: o login seguinte não volta para a tela em que a pessoa estava. */
let signedOut = false;
export function wasSignedOut(): boolean {
  return signedOut;
}

/** Guarda a sessão no cache e o CSRF em memória. */
export function setSession(client: QueryClient, session: SessionResponse | null): void {
  if (session) signedOut = false;
  setCsrfToken(session?.csrfToken ?? null);
  client.setQueryData(queryKeys.session(), session);
}

function isSessionQuery(queryKey: readonly unknown[]): boolean {
  return queryKey.length === 1 && queryKey[0] === queryKeys.session()[0];
}

/**
 * Encerra a sessão local: dados de outra pessoa nunca ficam em cache, nem a área escolhida, nem o rascunho de
 * Publicar (os envios em andamento são interrompidos).
 */
export function clearSession(client: QueryClient): void {
  // A ordem importa: primeiro a sessão vira nula (guardas e layouts reagem); depois o resto sai do cache.
  setSession(client, null);
  setSelectedWorkspaceId(null);
  discardDraft();
  void client.cancelQueries({ predicate: (query) => !isSessionQuery(query.queryKey) });
  client.removeQueries({ predicate: (query) => !isSessionQuery(query.queryKey) });
  client.getMutationCache().clear();
}

export interface UseSessionResult {
  session: SessionResponse | null;
  user: SessionUser | null;
  /** Área em que as requisições operam (para ADMIN pode ser diferente de `user.workspace`). */
  activeWorkspace: WorkspaceRef | null;
  isAdmin: boolean;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

export function useSession(): UseSessionResult {
  const query = useQuery(sessionQueryOptions);
  const session = query.data ?? null;
  return {
    session,
    user: session?.user ?? null,
    activeWorkspace: session?.activeWorkspace ?? null,
    isAdmin: session?.user.role === 'ADMIN',
    isLoading: query.isPending,
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}

/**
 * Sessão das rotas autenticadas, fornecida pelo guarda (app/guards.tsx → RequireSession). As telas leem o
 * usuário daqui, e não direto do cache: quando a sessão termina (Sair, 401), o guarda desmonta as telas; se
 * uma delas renderizar um instante antes, ainda enxerga a última sessão válida em vez de quebrar.
 */
export const AuthenticatedSessionContext = createContext<SessionResponse | null>(null);

/** Usuário da sessão em telas que só existem atrás do guarda de rota (nunca nulo lá). */
export function useCurrentUser(): SessionUser {
  const session = useContext(AuthenticatedSessionContext);
  if (!session) throw new Error('useCurrentUser fora de uma rota autenticada');
  return session.user;
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => {
      // Outra pessoa pode estar entrando neste navegador: nenhuma área escolhida antes vale para ela.
      setSelectedWorkspaceId(null);
      return apiFetch('/auth/login', {
        method: 'POST',
        body,
        schema: sessionResponseSchema,
        onUnauthorized: 'throw',
      });
    },
    onSuccess: (session) => {
      client.clear();
      setSession(client, session);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => {
      // Antes de a sessão acabar no servidor: assim os envios abandonados ainda conseguem ser apagados lá.
      discardDraft();
      return apiFetch<void>('/auth/logout', { method: 'POST', onUnauthorized: 'throw' });
    },
    // Mesmo se o servidor falhar ou estiver fora do ar, a sessão local é encerrada.
    onSettled: () => {
      signedOut = true;
      clearSession(client);
    },
  });
}

/**
 * POST /me/password: confere a senha atual, troca e devolve a sessão atual (as OUTRAS são derrubadas).
 * Serve à troca obrigatória do primeiro acesso e ao cartão "Senha" das Configurações.
 */
export function useChangePassword() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ChangePasswordRequest) =>
      apiFetch('/me/password', { method: 'POST', body, schema: sessionResponseSchema }),
    onSuccess: (session) => setSession(client, session),
  });
}

/**
 * ADMIN: passa a operar em outra área de trabalho. A escolha vale para a sessão do navegador e segue no
 * cabeçalho WORKSPACE_HEADER de toda requisição. Se a API recusar a área, a escolha anterior volta.
 */
export function useSwitchWorkspace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (workspaceId: string): Promise<SessionResponse> => {
      // Uma releitura da sessão que já saiu (ainda com a área anterior) não pode chegar depois e desfazer a troca.
      void client.cancelQueries({ queryKey: queryKeys.session() });
      const current = client.getQueryData<SessionResponse | null>(queryKeys.session());
      const previous = getSelectedWorkspaceId();
      // A própria área não precisa de cabeçalho.
      setSelectedWorkspaceId(current && workspaceId === current.user.workspace.id ? null : workspaceId);
      try {
        return await fetchSession();
      } catch (error) {
        setSelectedWorkspaceId(previous);
        throw error;
      }
    },
    onSuccess: (session) => {
      // Nada da área anterior pode continuar na tela: o cache dela sai ANTES de a sessão anunciar a área nova.
      dropWorkspaceQueries(client);
      setSession(client, session);
    },
  });
}
